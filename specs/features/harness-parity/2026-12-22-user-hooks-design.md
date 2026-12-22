# 用户可编程 Hooks（PreToolUse / PostToolUse）设计文档

## 1. 概述

### 1.1 问题/背景

对照 Claude Code 的 harness，LuxAI 目前只有宿主自带的确定性守卫（plan-mode 拒绝、审批管线、Office/网页访问守卫），用户和项目无法在工具生命周期的固定节点挂自己的确定性检查：例如“禁止改某个文件”“跑完编辑后必须执行 lint”“给某些工具调用补一条项目约定”。Claude Code 用 `PreToolUse` / `PostToolUse` 等 hooks 解决这个问题，且把 hook 的阻断语义做在循环的确定性层而不是提示词里。

LuxAI 的宿主层（`@lobsterai/dsh-bundle`）已经能拿到 DSH 的 `tools/pre-execute`、`tools/post-execute` 事件（`approval-guard.mjs`、`delivery-witness.mjs` 已在用），因此 v1 完全在宿主插件里实现，不修改 DSH 内核，也不依赖上游升级。

### 1.2 目标

- 提供 `PreToolUse` 与 `PostToolUse` 两个事件，用文件配置启用，未配置时零行为变化。
- `PreToolUse` 可以**拒绝**工具调用并把原因回灌给模型；`PostToolUse` 可以**阻断**结果（转为可纠正的错误）或**追加一段上下文**给下一步模型请求。
- 失败开放（fail-open）：hook 超时、崩溃、输出不可解析只告警，不阻断正常工具调用；只有明确的 exit 2 或 JSON 决策才生效。
- 配置透明、可版本化：全局 `<userData>/hooks.json` 与项目 `<session cwd>/.dsh/hooks.json` 叠加生效。
- 兼容性：新插件挂在根层，不改变 preset 内工具目录和已有插件顺序；配置检查走缓存，不拖慢热路径。

## 2. 用户场景

### 场景 1: 项目保护文件

**Given** 项目根目录下有 `.dsh/hooks.json`，`PreToolUse` matcher 为 `edit|write`，命令检查 `tool_input.file_path` 是否指向 `.env`。
**When** 模型尝试编辑 `.env`。
**Then** hook 以 exit 2 结束并输出原因；工具调用在审批前被拒绝，模型收到原因并改走其它方案。

### 场景 2: 编辑后强制检查

**Given** 用户配置 `PostToolUse` matcher 为 `edit|write`，命令运行项目 lint/测试。
**When** 一次编辑成功。
**Then** 命令 exit 0 且输出 `{"decision":"block","reason":"..."}` 时，工具结果变成失败并带反馈；或输出 `{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"..."}}` 时，下一步请求收到这条上下文。

### 场景 3: 未配置 hooks

**Given** 两个配置文件都不存在。
**When** 任意工具调用。
**Then** 监听器立即放行；只在缓存 TTL 内做一次廉价的文件存在性检查。

## 3. 功能需求

- FR-1：事件 `PreToolUse`（挂 `tools/pre-execute`，`prepend: true`，排在内置审批之前）与 `PostToolUse`（挂 `tools/post-execute`，在 `next()` 之后叠加）。
- FR-2：matcher 是工具名正则，缺省/空/`*` 匹配全部工具；匹配对象是 DSH 的完整工具名（含 MCP 前缀）。
- FR-3：配置文件为 JSON，形如 `{ "version": 1, "hooks": { "PreToolUse": [{ "matcher": "...", "hooks": [{ "type": "command", "command": "...", "timeout": 30 }] }] } }`。
- FR-4：hook 命令通过系统 shell 执行，工作目录为会话工作目录，stdin 收到 JSON 载荷。
- FR-5：PreToolUse 判定：exit 2 → deny；exit 0 + JSON `decision: "block"|"deny"` 或 `hookSpecificOutput.permissionDecision: "deny"|"block"` → deny。其余结果恢复为放行。
- FR-6：PostToolUse 判定：exit 2 或 JSON `decision: "block"` → block；JSON `additionalContext` / `hookSpecificOutput.additionalContext` → 追加为一条 user 角色的 notice 上下文；可同时存在。
- FR-7：超时默认 30s、上限 120s；stdout/stderr 各截断到 64K 字符；工具结果里送进载荷的文本截断到 16K 字符，非文本块只保留类型标记。
- FR-8：配置里每个事件最多 32 个 matcher 组、每组最多 8 条命令；非法正则、非法条目跳过并告警。

## 4. 实现方案

### 4.1 分层

- `dsh-bundles/lobsterai-host/plugins/user-hooks-helpers.mjs`：纯函数（配置规范化、匹配、载荷构造、输出解释、子进程执行器），无 `@deepseek-ai/*` 依赖，可被 Vitest 直接导入。
- `dsh-bundles/lobsterai-host/plugins/user-hooks-runtime.mjs`：`applyUserHooks(ctx, deps)`，负责配置读取缓存、会话上下文解析和两个 DSH 事件监听；`createUserMessage` 用可注入依赖，默认懒加载 `@deepseek-ai/dsh-llm`。
- `dsh-bundles/lobsterai-host/plugins/user-hooks.mjs`：Cordis 插件壳，只声明 `name` / `inject` 并调用 `applyUserHooks`。

### 4.2 配置路径与叠加

- 全局：`path.dirname(workspacesDir)/hooks.json`（即 Electron `userData/hooks.json`）。`workspacesDir` 未配置时跳过。
- 项目：`<session cwd>/.dsh/hooks.json`，与项目技能目录 `.dsh/skills` 同一约定。
- 两层的同名事件都会生效：先全局后项目，先匹配到的先执行；第一个阻断生效（PreToolUse 短路）。
- `statSync` 命中未变化文件走缓存；不存在的路径记 5 秒 miss 缓存，避免网络盘上每次工具调用都 stat。

### 4.3 载荷与输出

stdin JSON：

```json
{
  "hook_event_name": "PreToolUse",
  "session_id": "...",
  "agent_id": "main",
  "cwd": "/path/to/session/workspace",
  "tool_name": "bash",
  "tool_use_id": "call-1",
  "call_id": "call-1",
  "tool_input": { "command": "..." },
  "tool_response": { "is_error": false, "content": "..." }
}
```

- `tool_response` 仅 PostToolUse 出现，文本块截断到 16K 字符，图片等非文本块用 `[image]` 之类的占位符。
- 环境变量额外注入 `LOBSTERAI_HOOK_EVENT`、`LOBSTERAI_HOOK_SESSION_ID`、`LOBSTERAI_HOOK_AGENT_ID`、`LOBSTERAI_HOOK_CWD`、`LOBSTERAI_HOOK_TOOL_NAME`，方便脚本不解析 stdin 也能分支。
- PostToolUse 追加的上下文用 `createUserMessage` 构造 `source: { kind: 'lobster-user-hook', form: 'notice', summary }`，summary 截到 100 字符以内；追加在已有 `additionalContexts` 之前。

### 4.4 确定性边界与顺序

- PreToolUse 监听器 `prepend: true`，位于 `approval-guard` 的审批判定之前；用户 hook 拒绝时不会弹出审批请求，也不会执行工具。
- 用户 hook 不允许“替用户放行”：v1 只支持 deny / block / context，忽略 `allow` 之类输出，避免绕过审批与插件敏感操作守卫。
- PostToolUse 只在下游（原始结果和其它插件）已经完成之后叠加；hook 自身的执行失败不改变原结果。

### 4.5 注册与兼容性

- 在 `dsh-bundles/lobsterai-host/cordis.patch.yml` 顶层插入 `lobster-user-hooks`，使用相对路径 `./plugins/user-hooks.mjs`（与 `lobster-approval-guard` 相同）。
- `shared-state.mjs` 的 `pluginsReady` 增加 `userHooks`，启动/卸载时置位。
- `scripts/dsh-upgrade-check.cjs` 的 `REQUIRED_LOBSTER_PLUGIN_IDS` 增加 `lobster-user-hooks`，防止后续 DSH 升级把插件静默移除。
- 不修改任何既有插件的事件顺序、工具目录、系统提示或压缩逻辑；未配置 hooks 时行为与现状完全一致。

## 5. 边界情况

| 场景 | 处理 |
|------|------|
| 配置文件不存在 | 直接放行；miss 缓存 5 秒 |
| 配置不是合法 JSON | 记录一次告警（按 mtime 去重），该文件视为未配置 |
| 非法 matcher 正则 | 跳过该 matcher 组并告警 |
| hook 超时 / 无法启动 / 非 0 非 2 退出 | 告警并放行（fail-open） |
| hook 输出协议 JSON 解析失败 | 视为无决策，放行 |
| hook 在取消信号期间仍在跑 | 终止子进程，不产生决策 |
| 同一事件命中多个 hook（PostToolUse） | 依次执行；任一 block 则整体 block；多条上下文按顺序拼接 |
| 工具结果含图片/大段文本 | 只送截断后的文本和 `[type]` 占位符 |
| 会话无工作目录 | 只读取全局配置，脚本 cwd 沿用宿主进程默认 cwd |
| Windows shell | 统一 `spawn(command, { shell: true })`；超时用 `taskkill /T /F` 结束进程树 |

## 6. 涉及文件

- `dsh-bundles/lobsterai-host/plugins/user-hooks-helpers.mjs`（新增）
- `dsh-bundles/lobsterai-host/plugins/user-hooks-runtime.mjs`（新增）
- `dsh-bundles/lobsterai-host/plugins/user-hooks.mjs`（新增）
- `dsh-bundles/lobsterai-host/cordis.patch.yml`
- `dsh-bundles/lobsterai-host/plugins/shared-state.mjs`
- `scripts/dsh-upgrade-check.cjs`
- `tests/dshUserHooks.test.ts`（新增）

## 7. 验收标准

- 新增测试覆盖：配置规范化、matcher、载荷、输出解释（含 exit 2、两种 JSON 形状、超时/异常）、子进程真实执行（stdin 载荷、超时终止、取消）、插件级 PreToolUse 拒绝/放行与 PostToolUse 阻断/上下文注入。
- `npx vitest run tests/dshUserHooks.test.ts`、`tests/dshPlanExecution.test.ts`、`tests/dshUpgradeCheck` 相关脚本检查通过。
- 未配置 hooks 时 `PreToolUse` 走 `next()`，不改变审批、守卫与结果。

## 8. 后续分项（不在本次范围）

- 设置页管理 hooks（IPC/SQLite），仍可复用本插件的配置文件与协议。
- `Stop` hook 语义与读时投影属于 DSH 内核能力，由上游扩展点承接。

## 9. 实施状态（2026-12-22）

已完成并合入主仓库 `E:\zefu\code\git\LobsterAI\LobsterAI`：

- 新插件文件：`user-hooks.mjs`、`user-hooks-runtime.mjs`、`user-hooks-helpers.mjs`；`cordis.patch.yml` 注册 `lobster-user-hooks`；`shared-state.mjs` 增加 `pluginsReady.userHooks`；`scripts/dsh-upgrade-check.cjs` 门禁与健康检查覆盖该插件。
- 验证：`tests/dshUserHooks.test.ts` 18/18 通过；连同 `tests/dshPlanExecution.test.ts`、`tests/startupDshBundles.test.ts` 共 27/27 通过；`npm run dsh:upgrade-check` 通过（9 个 LobsterAI 插件 ready，含 `userHooks`）。
- 顺带修复：`scripts/dsh-upgrade-check.cjs` 的临时 profile 清理由 `fs.rmSync(tempRoot, { recursive: true })` 改为 `dsh-remove-tree.cjs` 的 `removeTree()`。在本机 Electron 内置 Node（`ELECTRON_RUN_AS_NODE`，node 24.23.0）下前者会穿过 junction 删除 `dsh-bundles` 源码；`scripts/verify-dsh-remove-tree.cjs` 已确认后者安全。
