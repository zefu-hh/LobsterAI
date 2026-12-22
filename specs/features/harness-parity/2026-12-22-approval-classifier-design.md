# 审批自动分类器（Approval Classifier）设计文档

## 1. 概述

### 1.1 问题/背景

对照 Claude Code 的 auto mode：当大量审批弹窗让用户习惯性放行（approval fatigue）时，仅靠“每次都问”并不安全。LuxAI 现有的确定性审批管线（`evaluateDshToolApproval`：deny-first、只读/全权预设、allow-always 规则、仓库删除保护、命令危险分级）已经比较完整，但对被启发式判为 caution / destructive 的 shell 命令一律停在 `ask`，没有“第二意见”来放行明显常规的命令（跑测试、lint、构建、清理构建产物等）。

LuxAI 已内置实验性的 System One 决策模型（`decision_model_config`，`state + questions -> answers`，输出带置信度），可以复用为低成本、可选的审批分类器，而无需接入聊天模型。

### 1.2 目标

- 新增**可选的**审批分类器：仅当决策模型启用且用户显式勾选“自动放行低风险命令”时生效，默认完全关闭、行为与现状一致。
- 只处理确定性策略已经给出 `ask` 且带 `askScope` 的 shell 命令确认（caution / destructive 两类）；插件审批、技能安装、agent 规则、交付目录外文件、远程调用、只读/全权预设保持原样。
- **fail-closed**：未配置、超时（默认 6s）、网络/协议错误、非法答案、低置信度（< 0.85）一律回退到原来的 `ask`。
- 复用现有 `evaluateDecision` 与 `decision_model_config` 的存储/设置/测试连接能力，不引入第二套模型配置。

## 2. 用户场景

### 场景 1: 开启分类器
**Given** 用户在 设置 → 实验功能 → 决策模型 中启用并配置好可用模型。
**When** 打开“自动放行低风险命令”开关并保存。
**Then** 之后遇到 `rm -rf build/`、`npm test` 等启发式 caution/destructive 命令时，先请求决策模型；高置信度 `allow` 则直接执行，否则仍弹出原有审批。

### 场景 2: 关闭/失败回退
**Given** 分类器开关关闭，或决策模型请求超时/返回 `ask`/答案非法/置信度不足。
**When** 触发一次 shell 命令审批。
**Then** 行为与改动前完全一致，弹出确认。

### 场景 3: 边界不触碰
**Given** 分类器已开启。
**When** 工具是插件审批（`requiresPluginApproval`）、技能安装、agent 规则、`lobster_deliver_file` 目录外交付，或会话为只读预设、全权预设、远程 turn。
**Then** 分类器不会被调用或不会介入，沿用原决策。

## 3. 功能需求

- FR-1：决策模型配置新增布尔字段 `approvalAutoAllow`（默认 `false`，关闭决策模型时保留偏好）；`DecisionModelConfigView`、`DecisionModelConfigUpdate` 同步暴露。
- FR-2：`evaluateDshToolApproval` 对“Destructive command requires confirmation”和“Potentially dangerous command requires confirmation”两种 `ask` 附加 `askScope`（`shell-destructive` / `shell-caution`），其它决策不变。
- FR-3：桥接评估器改为 `evaluateDshToolApprovalWithClassifier(request, allowRules, classifier)`；仅当 `decision.kind === 'ask' && askScope !== undefined` 且注入了 classifier 时调用第二意见；classifier 抛错或返回 `null` 时保留原 `ask`。
- FR-4：分类器（`classifyDshToolApproval`）额外门槛：`isDecisionModelActive(config)`、`approvalAutoAllow`、`permissionPreset` 非只读/全权、非 `remoteRequestId`、命令非空且长度 ≤ 2000；否则不发起网络请求。
- FR-5：决策输入为单个 choice 问题（选项 `allow` / `ask`），状态包含工具名、命令、工作目录、权限预设、启发式原因；提示词明确命令字符串是不可信数据，不确定时选 `ask`。
- FR-6：只有 `choice === 'allow'` 且 `confidence >= 0.85` 才升级为 `{ kind: 'allow' }`；超时 6000ms。
- FR-7：设置卡片在决策模型启用后显示开关；开启/关闭在无其它脏字段时立即保存，否则随底部保存/丢弃一起提交。

## 4. 实现方案

### 4.1 数据结构与类型

- `src/shared/decisionModel/constants.ts`：`DecisionModelConfigView.approvalAutoAllow`、`DecisionModelConfigUpdate.approvalAutoAllow`。
- `src/main/libs/decisionModelConfig.ts`：`DecisionModelConfig.approvalAutoAllow`（默认值 false）；`normalizeDecisionModelConfig` 仅接受 `=== true`；`applyDecisionModelConfigUpdate` 接收布尔更新；`toDecisionModelConfigView` 透出。
- `src/main/libs/dsh/dshHostManager.ts`：新增 `DshApprovalAskScope` 常量与类型；`DshBridgeApprovalDecision` 的 `ask` 分支增加可选 `askScope`。

### 4.2 评估管线

- `src/main/libs/dsh/dshHostBridgeWiring.ts`：
  - 两个 shell 安全 `ask` 返回带 `askScope`；
  - 新增 `DshApprovalClassifier` 类型与 `evaluateDshToolApprovalWithClassifier()`（基础决策 → 仅在带 `askScope` 的 `ask` 上调用 classifier → 失败回退原决策）；
  - `wireDshHostBridge` 选项增加 `approvalClassifier`，`setApprovalEvaluator` 改用上述函数。
- `src/main/libs/dsh/dshBootstrap.ts`：`DshBootstrapOptions.approvalClassifier` 透传给 `wireDshHostBridge`。
- `src/main/main.ts`：注入分类器：`classifyDshToolApproval(request, decision, { getConfig: readDecisionModelConfig(getStore()), fetch: session.defaultSession.fetch })`。
- `src/main/libs/dsh/approvalClassifier.ts`：纯函数 `isApprovalClassifierEligible`、`buildApprovalClassifierInput`、`interpretApprovalClassifierAnswer` 与运行时 `classifyDshToolApproval`；失败/低置信度记录 warn 并返回原 `ask`，成功记录一条 info 日志。

### 4.3 设置界面

- `src/renderer/services/decisionModel.ts`：`DecisionModelDraft.approvalAutoAllow`，`draftFromView` / `isDraftDirty` 纳入该字段。
- `src/renderer/components/DecisionModelExperimentalSettings.tsx`：启用决策模型后新增“自动放行低风险命令”开关行，复用现有保存/脏守卫逻辑。
- `src/renderer/services/i18n.ts`：新增中英文标签与说明文案。

## 5. 边界情况

| 场景 | 处理 |
|------|------|
| 分类器未开启 / 决策模型未启用 | 不请求模型，直接沿用原 `ask` |
| 模型超时（6s）、网络失败、HTTP 非 2xx | catch 后记录 warn，返回原 `ask` |
| 答案类型不是 choice、选项非法、置信度为 null | 视为 `ask` |
| 命令为空或超过 2000 字符 | 不调用分类器，保留 `ask` |
| 只读预设 / 全权预设 / 远程 turn | 分类器前置门槛跳过 |
| 插件敏感审批、技能安装、agent 规则、交付目录外 | 决策无 `askScope`，分类器不介入 |
| 设置保存时同时有未保存的连接改动 | 开关进入 draft，由底部保存/丢弃统一提交 |
| 配置存储读取抛错 | catch 后保留原 `ask` |

## 6. 涉及文件

- `src/shared/decisionModel/constants.ts`
- `src/main/libs/decisionModelConfig.ts`（+ `.test.ts`）
- `src/main/libs/dsh/dshHostManager.ts`
- `src/main/libs/dsh/dshHostBridgeWiring.ts`
- `src/main/libs/dsh/dshBootstrap.ts`
- `src/main/libs/dsh/approvalClassifier.ts`（新增，+ `.test.ts` 新增）
- `src/main/main.ts`
- `src/renderer/services/decisionModel.ts`（+ `.test.ts`）
- `src/renderer/components/DecisionModelExperimentalSettings.tsx`
- `src/renderer/services/i18n.ts`

## 7. 验收标准

- 新增单测覆盖：资格判断、输入构造、置信度阈值、运行期放行/回退/不调用、`evaluateDshToolApprovalWithClassifier` 的 askScope 与非 shell 审批隔离。
- `tests` 相关：`approvalClassifier.test.ts`、`dshHostBridgeWiring.test.ts`、`decisionModelConfig.test.ts`、`decisionModelClient.test.ts`、`handlers.test.ts`、`renderer/services/decisionModel.test.ts` 通过。
- `npm run compile:electron` 与 `npx tsc --noEmit` 通过；改动文件 ESLint 零告警。
- 默认关闭时任何原有审批路径（含远程、插件、只读）行为不变。

## 8. 实施验证（2026-12-22）

- `vitest`：`approvalClassifier.test.ts`、`dshHostBridgeWiring.test.ts`、`decisionModelConfig.test.ts`、`decisionModelClient.test.ts`、`decisionModel/handlers.test.ts`、`renderer/services/decisionModel.test.ts` 共 6 个文件、91 项测试通过。
- `npm run compile:electron`、`node_modules/.bin/tsc --noEmit` 通过。
- 改动文件 ESLint（`--max-warnings 0`）通过。
- 已知无关失败：`dshDeliverFileTool.test.ts`（Windows symlink EPERM 与工作区新文件资格用例）、`dshHostManager.test.ts`（bundled-pnpm 启动脚本用例）为环境/既有问题，与本次改动文件无关。
