# 内置验证子代理（lobster_verify）设计文档

## 1. 概述

### 1.1 问题/背景

对照 Claude Code 的 Verification 内置子代理：主代理容易“自信地宣布完成”，而现有的 `delivery-witness` 只证明文件确实写入、`PostToolUse` hooks 需要用户自己配置，缺少一个开箱即用、上下文隔离、只读的复核角色。

LuxAI 已有 `subagent`（委派给配置的专家/同代理子任务）与每代理人格/上下文隔离机制，但没有内置的“验证者”。本功能在宿主层新增统一工具 `lobster_verify`：主代理在声称完成或交付前调用它，启动一个隔离的只读子代理检查实际工作区，返回 `PASS` / `NEEDS_FIX` 与证据，不依赖 DSH 内核升级，也不改动已配置的专家智能体。

### 1.2 目标

- 新增工具 `lobster_verify({ task, files?, criteria? })`，同步等待子代理完成并返回 `VERDICT`、`report`。
- 验证子代理运行在**隔离上下文 + 只读能力**：独立人格提示、无记忆、无技能、无专家配置；通过单调 `ctx.tools.guard` 只放行 `read`、`read_image`、`glob`、`grep`、`web_search`、`web_fetch`，其余工具（写/编辑/命令/委派/交付/记忆/嵌套验证）一律拒绝。
- 失败安全：子代理非正常结束（error/aborted/max-tokens/超时）或无 `VERDICT` 标记时，结果统一为 `unknown`（未验证），绝不误报为 `PASS`；工具本身不替模型放行任何操作。
- 提示层收口：向普通 LobsterAI 代理注入简短“完成前验证”指引；验证子代理本身看不到该指引。
- 不改变既有工具目录中的其它工具、不改变默认专家/代理表、不新增 UI 入口。

## 2. 用户场景

### 场景 1: 完成前自检
**Given** 主代理刚修改了若干代码文件。
**When** 它在最终答复或 `lobster_deliver_file` 之前调用 `lobster_verify`，传入任务摘要、修改的文件路径与验收标准。
**Then** 工具启动只读验证子代理（独立会话、标签 `Verification`），等待其报告；`VERDICT: PASS` 时返回 `Verification: PASS` 与报告；`NEEDS_FIX` 时主代理收到具体问题并修复后重验。

### 场景 2: 验证者无法修改
**Given** 验证子代理正在运行。
**When** 它尝试 `edit` / `write` / `bash` / `pwsh` / `subagent` / `lobster_deliver_file` / `lobster_verify` 等任何非白名单工具。
**Then** 单调守卫在工具边界拒绝并说明“验证子代理只读，请检查并报告”。

### 场景 3: 异常/超时
**Given** 验证子代理提前失败、被取消、达到 token 上限或 300 秒超时。
**When** 主代理收到工具结果。
**Then** 结果为 `Verification: UNKNOWN (not verified)`，提示主代理不得声称已通过验证。

## 3. 功能需求

- FR-1：注册工具 `lobster_verify`，参数 `task`（必填，≤ 4000 字符）、`files`（≤ 50 项，≤ 1024 字符/项，去重）、`criteria`（≤ 20 项，≤ 1000 字符/项）；非法参数以明确错误返回。
- FR-2：执行时 `resolveSessionWorkspaceDir` 解析会话工作目录；无目录或无 `spawn` provider 时报错，不启动子代理。
- FR-3：启动前写入合成会话上下文（`agentId: 'verification'`、`workspaceDir`、`permissionPreset: 'read-only'`、`memoryEnabled: false`、`allowedSkillIds: []`、`customSystemPrompt` 为只读验证者人格），子代理结束后清理。
- FR-4：用 `ctx.subagents.startActivation({ provider: 'spawn', childId, parent, label: 'Verification', prompt, cwd, maxDepth: DELEGATE_MAX_DEPTH, signal, delivery: 'caller' })` 启动子代理并 `await started.result`。
- FR-5：父调用信号与 300 秒超时合并为 AbortSignal；超时返回 `unknown`。
- FR-6：报告解析：拼接文本块并截断到 24K 字符；匹配行首 `VERDICT: PASS | NEEDS_FIX | FAIL`（兼容 Markdown 修饰、全角冒号、中文/英文上下文）；`PASS → pass`，`NEEDS_FIX/FAIL → needs_fix`，否则 `unknown`。`stopReason !== 'completed'` 一律 `unknown`。
- FR-7：单调守卫只对验证子会话生效（`exec.agent.session.id` 命中存活集合），白名单 `read/read_image/glob/grep/web_search/web_fetch`，返回拒绝理由。
- FR-8：系统提示注入 `lobsterai:verification-guidance`（位于 `TOOL_SUBAGENT` 之后）：仅在工具对当前 scope 可见、非验证子会话、非副对话时显示。
- FR-9：插件注册在 `preset-lobsterai` 预设插件列表内（与 `edit-progress` 同级），只对 LobsterAI 默认预设代理可见；`dsh-upgrade-check` 增加存在性门禁。

## 4. 实现方案

- `dsh-bundles/lobsterai-host/plugins/verification-agent-helpers.mjs`（纯函数，无 DSH 依赖）：
  - 常量：工具名、子代理标签、验证者 `customSystemPrompt`、工具描述、提示指引、限制与超时；
  - `isVerificationToolAllowed`、`normalizeVerificationArgs`、`buildVerificationPrompt`、`buildVerificationChildContext`、`parseVerificationReport`、`formatVerificationText`。
- `dsh-bundles/lobsterai-host/plugins/verification-agent.mjs`（Cordis 插件）：
  - `ctx.tools.guard`：只读白名单守卫；
  - `defineTool` + `ctx.tools.register`：`lobster_verify` 工具，使用 `ctx.subagents` 启动并等待子代理；
  - `ctx.systemPrompt.section`：完成前验证指引；
  - `ctx.effect` 清理守卫、工具与提示段。
- `dsh-bundles/lobsterai-host/cordis.patch.yml`：`preset-lobsterai.config.plugins` 新增 `lobster-verification-agent` 行。
- `scripts/dsh-upgrade-check.cjs`：校验该预设插件行存在且未禁用。
- `tests/dshVerificationAgent.test.ts`：参数校验/限制、提示构造、合成上下文、只读白名单、VERDICT 解析、输出格式化。

### 4.1 只读与隔离说明

- 只读由**单调工具守卫**保证（不依赖提示词自觉，也不受会话 presets 影响）；验证子代理的合成上下文同时声明 `permissionPreset: 'read-only'`，让审批桥与宿主工具按只读语义处理。
- 子代理沿用父会话当前模型与沙箱（DSH 对子代理不单独改 sandbox），但所有非只读工具在守卫处直接拒绝。
- 不写入 `state.agents`、不打扰 `syncAgents` 计数与 Available Specialist Agents 列表，避免影响既有专家/委派行为。
- 验证子代理以 `delivery: 'caller'` 启动，结果只返回本次工具调用；子代理会话正常归档/清理，不触发主代理的完成通知。

## 5. 边界情况

| 场景 | 处理 |
|------|------|
| `task` 为空 / 超长，`files`/`criteria` 非数组 | 抛出明确错误，不启动子代理 |
| 无 calling agent / 无工作目录 / 无 spawn provider | 抛出明确错误 |
| 父调用被取消 | AbortSignal 传给激活；工具按取消语义收尾并清理上下文 |
| 验证超过 300 秒 | 中止子代理并返回 `unknown` 文本 |
| 子代理 `stopReason` 非 `completed` | `verdict: 'unknown'`，附带 diagnostic/部分报告 |
| 输出无 `VERDICT` 标记或非文本 | `verdict: 'unknown'`，报告保留原文；渲染为“not verified” |
| 验证子会话内再次调用 `lobster_verify` 或任何变更工具 | 守卫 / 工具前置检查拒绝 |
| 计划模式（plan mode） | 不在只读白名单内，被现有 plan-mode 守卫拒绝（计划阶段无需验证） |
| 远程 host 工具调用 | `lobster_verify` 依赖本地子代理；由现有远程工具过滤决定可见性 |

## 6. 涉及文件

- `dsh-bundles/lobsterai-host/plugins/verification-agent-helpers.mjs`（新增）
- `dsh-bundles/lobsterai-host/plugins/verification-agent.mjs`（新增）
- `dsh-bundles/lobsterai-host/cordis.patch.yml`
- `scripts/dsh-upgrade-check.cjs`
- `tests/dshVerificationAgent.test.ts`（新增）
- 设计文档：本文件

## 7. 验收标准

- `tests/dshVerificationAgent.test.ts` 全部通过（7 项）。
- `npm run dsh:upgrade-check` 通过（dump-config 校验 `preset-lobsterai` 中存在启用的 `lobster-verification-agent`，live boot 正常，bundle 文件保持完整）。
- 未调用 `lobster_verify` 时对现有会话/审批/工具目录无任何可见变化；仅在提示段新增一段完成前验证指引。

## 8. 实施验证（2026-12-22）

- `tests/dshVerificationAgent.test.ts`：7/7 通过。
- `npm run dsh:upgrade-check`：通过（含 verification-agent 预设门禁；bundle 62 个文件完整）。
- 说明：本功能未改动 TypeScript 业务代码，无新增类型错误面。
