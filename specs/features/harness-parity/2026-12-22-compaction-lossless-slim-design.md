# 压缩无损中间层（Compaction Slim Pass）设计文档

## 1. 概述

### 1.1 问题/背景

LuxAI 的上下文压缩集中在 `LobsterCompactionEngine`（继承 DSH `BasicCompactionEngine`）：平时不处理，压力达到阈值（约上下文窗口的 75–80%）后先用内置 `ToolResultPruner` 把超过 8192 字符的工具结果裁成 4096 头 + 1024 尾，仍不够才调用 LLM 做摘要（有损）。

对照 Claude Code 的多级压缩阶梯（Budget Reduction → Snip → Microcompact → Context Collapse → Auto-Compact），LuxAI 缺少一个**阈值之前、不调用模型**的中间档：在上下文接近阈值时提前瘦身，避免过早触发摘要，同时让真正需要的摘要输入更小、成本更低。内置 pruner 的配置固定且只在到达阈值后才运行，没有按结果“年龄”分档、也不处理旧图片等富媒体块。

### 1.2 目标与原则

- **无损/可回放**：不做 LLM 摘要；沿用 DSH `ToolResultPruner` 的持久化协议（`compaction/prune` 影子计价事件 + 带 `surfaceOp.replace` 的 `tool/result` 替换事件），原始事件仍留在日志中可回放。
- **只动旧的、过大的工具结果**：最近 `keepRecentNodes`（默认 8）个 surface 节点完全不动；更早的 `tool/result` 若文本超过 `textChars`（默认 2400 码点）裁成 `headChars`（1200）+ 标记 + `tailChars`（300），旧的非文本块（图片等）替换为短占位文本。
- **提前触发**：压力达到 `pressureRatio × thresholdTokens`（默认 0.7，即约窗口的 55–60%）就尝试本档；由于转换幂等，同一结果不会反复裁剪；改完重新计量——若已低于压缩阈值则本步直接结束，不再做摘要。
- **零副作用**：候选为空时不追加任何事件，不改行为、不影响提示缓存；只在需要时扫描一次 surface。

## 2. 用户场景

### 场景 1: 提前瘦身避免摘要
**Given** 长会话里有很多较早的大段工具输出（如日志、文件读取）。
**When** pre-step 压力达到 `0.7 × thresholdTokens`。
**Then** 仅较早且超预算的结果被裁成头 + 省略标记 + 尾，旧图片变成占位符；重新计量后若低于阈值，不发生摘要。

### 场景 2: 仍需要摘要
**Given** 瘦身后压力仍达到压缩阈值。
**When** 本步继续执行原有压缩流程。
**Then** 内置 `ToolResultPruner` 与（如需要）LLM 摘要照常进行，但摘要输入更小、费用更低。

### 场景 3: 结果在最近窗口中
**Given** 最新几条消息里有很大的工具输出。
**When** 达到软阈值。
**Then** 最近 `keepRecentNodes` 个节点不被瘦身档处理，保留给模型完整阅读；若最终超过压缩阈值，仍由既有压缩路径处理。

## 3. 功能需求

- FR-1：新增纯函数模块 `compaction-slim-helpers.mjs`（无 DSH 依赖）：
  - `SLIM_DEFAULTS` / `resolveSlimOptions()`：`pressureRatio 0.7`、`keepRecentNodes 8`、`textChars 2400`、`headChars 1200`、`tailChars 300`、`maxCandidates 24`，并对越界值做钳制（`headChars + tailChars <= textChars - 1`）。
  - `measureToolResultContent`：按 Unicode 码点统计文本字符数与非文本块数量。
  - `selectSlimCandidates(entries, options)`：按 surface 顺序保留末尾 `keepRecentNodes` 个节点，只选更早的 `tool/result`；`textChars > textChars` 触发文本裁剪、`mediaBlocks > 0` 触发媒体占位；受 `maxCandidates` 限制。
  - `rewriteToolResultContent(content, candidate, options)`：文本按“全文码点流”保留前 `headChars` 与后 `tailChars`，中间插入省略标记（含省略字符数）；同时支持多文本块与富媒体块，富媒体仅在其原位置替换为 `[older <type> omitted to save context]`；无需改动时返回 `null`。CJK 与代理对安全（按 `Array.from` 码点切分）。
- FR-2：`LobsterCompactionEngine._slimSurface(agent, options)`：
  - 遍历当前 surface 节点，构造候选条目并调用以上纯函数；
  - 对每个候选取原 `tool/result` 消息，生成替换内容，`freezeMessage` 冻结后依次追加：
    1. `compaction/prune`（`shadowedRange`、`shadowedSeqs:[seq]`、`shadowedTokenCount: tokenMeter.estimateMessage(original)`）
    2. `tool/result`（`{...event.data, message}` + `surfaceOp:{op:'replace',startSeq:seq,endSeq:seq}` + `sourceEventSeqs:[seq]`）
  - 记录一条 info 日志（重写数量与近似移除字符数）。
- FR-3：`compactPressure` 在首次 `measurePressure()` 之后、`if (!pressure.shouldCompact) return null` 之前插入：若 `!signal.aborted && pressure.surfaceTokens >= floor(thresholdTokens * 0.7)`，运行 `_slimSurface` 并在有变化时重新计量；随后沿用原有阈值判断、`toolResultPruner`、摘要循环与失败处理。
- FR-4：context-overflow 恢复路径（`compactIfNeeded('context-overflow')`）在内置 pruner 之前也先运行 `_slimSurface`。
- FR-5：不新增配置项、不改 DSH 内核、不改压缩提示词、不改 model-switch 失败语义；压缩阈值、保留策略、触发日志保持原样。

## 4. 实现方案与涉及文件

- 新增 `dsh-bundles/lobsterai-host/plugins/compaction-slim-helpers.mjs`（纯函数）。
- 修改 `dsh-bundles/lobsterai-host/plugins/compaction-engine.mjs`：
  - 从 `@deepseek-ai/dsh-llm` 引入 `freezeMessage`；
  - 引入 slim helpers；
  - 新增 `_slimSurface` 方法；
  - `compactPressure` 在阈值判断前插入软阈值瘦身档并重新计量；
  - overflow 恢复路径在 `toolResultPruner.pruneSession` 之前调用 `_slimSurface`。
- 新增测试 `tests/dshCompactionSlim.test.ts`（8 项）：选项钳制、内容度量、候选选择（年龄窗口/文本阈值/媒体/上限）、文本裁剪与字符计数、CJK/emoji 码点安全、媒体占位、文本+媒体组合、边界无变化。

## 5. 边界情况

| 场景 | 处理 |
|------|------|
| 候选为空 / 文本未超预算 / 无媒体 | 不追加任何事件、返回 `changed: 0` |
| 最近 `keepRecentNodes` 个节点内的结果 | 不进入候选，保持原样 |
| 文本为空或只有媒体且未触发 stripMedia | 返回 `null`，无变化 |
| 多个文本块 | 按全局码点流切分头/尾，标记只插入一次，非文本块保持原位置 |
| emoji / CJK | `Array.from` 码点切分，不破坏代理对 |
| 已被瘦身的结果 | 内容已小于 `textChars`，再次运行不匹配候选（幂等） |
| 信号已取消 | `compactPressure` 不运行本档；`_slimSurface` 本身无异步等待 |
| 瘦身后仍高于阈值 | 继续原有 `toolResultPruner` 与 LLM 摘要流程 |
| 事件日志/回放 | 原始 `tool/result` 事件仍保留；`compaction/prune` 提供影子计价，与内置 pruner 协议一致 |

## 6. 验收标准与实施验证（2026-12-22）

- `tests/dshCompactionSlim.test.ts` 8/8 通过；`tests/dshCompactionEngine.test.ts` 17/17 通过（既有压缩辅助逻辑不受影响）。
- `node --check` 校验 `compaction-engine.mjs`、`compaction-slim-helpers.mjs` 语法通过。
- `npm run dsh:upgrade-check` 通过：dump-config 12 个 LobsterAI 插件 verified，live boot 正常，bundle 64 个文件完整。
- 说明：本项仅改动宿主插件（`.mjs`）与新增测试/文档，未触碰 TypeScript 业务代码；不新增 UI 与配置项。
