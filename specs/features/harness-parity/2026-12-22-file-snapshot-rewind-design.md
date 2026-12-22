# 文件快照回滚（File Snapshot & Rewind）设计文档

## 1. 概述

### 1.1 问题/背景

LuxAI 已有 `delivery-witness`（写后证明文件存在与 SHA-256）与 `edit-progress`（重复编辑提醒），但主代理改坏文件后没有“改回之前”的确定性恢复路径：CLI 的 `git checkout` 不适合非 Git 工作区，也不能覆盖 Office 编辑工具（`word_edit`/`excel_edit`/`ppt_edit`）等 MCP 写操作，消息版本只记录聊天文本不记录文件内容。

对照 Claude Code 的 file-history checkpoint / `--rewind-files`，本功能在**宿主 + 主进程层**实现文件级快照与回滚：每次写类工具执行前记录目标文件的前像（内容寻址 blob + 元数据），模型可通过一个需审批的宿主工具 `lobster_rewind_files` 列出快照并回滚到某次调用之前的状态。

### 1.2 目标

- **写前自动快照**：在 `tools/execute`（已通过审批、即将执行工具体）前，对 `write` / `edit` / `apply_patch` / `word_edit` / `excel_edit` / `ppt_edit` 的目标路径调用主进程 `/dsh-bridge/file-snapshot`，由主进程读取并保存前像。
- **内容寻址与限额**：blob 以 SHA-256 命名去重；单文件上限 5 MB、单快照最多 20 个路径、每会话保留最近 100 个快照，超限裁剪并回收孤儿 blob。
- **精确回滚语义**：回滚到快照 S 表示恢复“S 对应工具调用之前”的工作区状态——对所有在 S 及之后被触及的路径，取**最早记录的写前状态**：原本不存在的文件删除，已存在的文件恢复内容；S 之后未触及的文件不动。
- **安全**：不写穿符号链接/目录；当前路径类型改变则跳过；blob 缺失或校验不通过则跳过不覆盖；写入采用临时文件 + rename。
- **模型入口需审批**：`lobster_rewind_files` 为新宿主工具（`action: list | rewind`），只读会话拒绝、远程会话拒绝、`workspace-write` 默认 `ask`（复用 allow-always 规则），`danger-full-access` 放行；fail-soft（快照失败/超时绝不阻断工具调用）。

## 2. 用户场景

### 场景 1: 让助手撤销刚才的修改
**Given** 助手用 `edit` 改了两个文件并新建了一个文件。
**When** 用户说“把刚才的改动撤销掉”。
**Then** 助手调用 `lobster_rewind_files({ action: 'list' })` 查看快照 → 请求用户确认 → 调用 `lobster_rewind_files({ action: 'rewind', snapshot_id })`；两个已有文件恢复原内容，新建文件被删除，结果列出 restored/deleted/skipped。

### 场景 2: 回滚后的再次编辑
**Given** 已回滚到快照 1。
**When** 助手继续编辑并再次做快照。
**Then** 快照序列继续追加，历史元数据不销毁；回滚到较早快照仍取对应窗口内的最早前像，且已一致的文件报告为 `unchanged`。

### 场景 3: 快照存储不可用
**Given** 桥接未启动、主进程超时（5 秒）或返回错误。
**When** 工具即将写文件。
**Then** 快照请求失败但被吞掉，工具照常执行；后续 `list` 中没有该次快照。

## 3. 功能需求

- FR-1：新增共享常量 `DSH_REWIND_FILES_TOOL = 'lobster_rewind_files'`、`DSH_BRIDGE_FILE_SNAPSHOT_PATH = '/dsh-bridge/file-snapshot'`。
- FR-2：宿主插件 `file-snapshots.mjs` 监听 `tools/execute`，仅对 `WITNESSED_MUTATION_TOOLS` 且非远程 host、未取消的调用，解析会话工作目录与目标路径（复用 `delivery-witness-helpers.mjs`），带 5 秒超时 + 父信号调用桥接；错误/超时/非 2xx 一律忽略。
- FR-3：`DshHostManager` 新增 `/dsh-bridge/file-snapshot` 路由与 `DshBridgeFileSnapshotHandler`；最多接收 20 个非空路径。
- FR-4：主进程 `FileSnapshotService`：
  - 存储布局：`<userData>/file-snapshots/sessions/<scopeDir>/snapshots.json`（会话元数据数组）、`<userData>/file-snapshots/blobs/<sha256>`；
  - 作用域键：`cowork:<coworkSessionId>` 优先，否则 `dsh:<sessionId>`；
  - `capture`：lstat 判定（不存在→`existed:false`；符号链接→`skipped:'symlink'`；非文件→`not-file`；>5MB→`too-large`；读取失败→`unreadable`），读取内容写 blob，追加快照序号 `seq`，超 100 条裁剪并回收仅被裁剪记录引用的 blob；
  - `list`：按序号倒序返回摘要；
  - `rewind`：以目标快照为起点向前扫描，按路径取最早记录，逐项恢复/删除/跳过/不变；blob 读取后重新校验 SHA-256，当前内容一致则记 `unchanged`。
- FR-5：所有服务操作串行化（Promise 链互斥），避免并发工具调用与回滚互相覆盖元数据。
- FR-6：宿主工具 `lobster_rewind_files`（`dshFileHistoryTool.ts`）：
  - `action: 'list'` 输出人类可读快照列表（id、时间、工具、call、文件与跳过原因）；
  - `action: 'rewind'` 需要 `snapshot_id`，输出恢复/删除/跳过摘要并记录一条 info 日志；
  - 参数错误抛出明确信息。
- FR-7：审批策略（`evaluateDshToolApproval`）：只读→拒绝；`remoteRequestId`→拒绝；全权→放行；allow-always 规则命中→放行；否则 `ask`（文案 `rewindFilesConfirm`，`zh`/`en` 均在 `src/main/i18n.ts`）。不携带 `askScope`，审批分类器不会介入。
- FR-8：`remote-tool-scope.mjs` 将 `lobster_rewind_files` 列为本地会话专属（远程会话不可见）；`dsh-upgrade-check` 的必需插件列表包含 `lobster-file-snapshots`。

## 4. 实现方案与涉及文件

- 新增 `src/main/libs/fileSnapshots/fileSnapshotService.ts`：`FileSnapshotService`、`resolveFileSnapshotKey`、常量与类型（仅 Node 内置模块，可直接 Vitest）。
- 新增 `src/main/libs/dsh/dshFileHistoryTool.ts`：
  - `createDshFileSnapshotHandler`（桥接回调）；
  - `createDshFileHistoryProvider`（`HostToolProvider` → `lobster_rewind_files`）；
  - `formatSnapshotListText` / `formatRewindResultText`。
- 新增 `dsh-bundles/lobsterai-host/plugins/file-snapshots.mjs`：写前快照宿主插件，顶层注册 `lobster-file-snapshots`。
- 修改：
  - `src/shared/dshEngine/hostConstants.ts`：新常量；
  - `src/main/libs/dsh/dshHostManager.ts`：`DshBridgeFileSnapshotRequest/Handler`、`setFileSnapshotHandler`、`/dsh-bridge/file-snapshot` 路由；
  - `src/main/libs/dsh/dshBootstrap.ts`：`fileSnapshotHandler` 选项透传；
  - `src/main/libs/dsh/dshHostBridgeWiring.ts`：`lobster_rewind_files` 审批分支；
  - `src/main/main.ts`：懒加载 `FileSnapshotService`（`userData/file-snapshots`）、注册 provider 与 handler；
  - `src/main/i18n.ts`：审批文案；
  - `dsh-bundles/lobsterai-host/cordis.patch.yml`：注册 `lobster-file-snapshots`；
  - `dsh-bundles/lobsterai-host/plugins/remote-tool-scope.mjs`：本地专属工具列表；
  - `scripts/dsh-upgrade-check.cjs`：必需插件 id。
- 测试：
  - `src/main/libs/fileSnapshots/fileSnapshotService.test.ts`（9 项，Windows 下 1 项符号链接用例跳过）；
  - `src/main/libs/dsh/dshFileHistoryTool.test.ts`（5 项）；
  - `tests/dshFileSnapshotsPlugin.test.ts`（3 项，真实本地 HTTP 桥接桩）。

## 5. 边界情况

| 场景 | 处理 |
|------|------|
| 快照请求超时/桥接不可用/返回非 2xx | 忽略，工具照常执行（fail-soft） |
| 路径为目录、符号链接、不可读、超过 5 MB | 记录 `skipped` 原因；回滚时跳过该路径 |
| 目标文件在回滚时已变成目录/符号链接 | 跳过（`path-changed`），不写穿 |
| blob 缺失 / 被篡改 | 跳过（`missing-blob` / `blob-corrupt`） |
| 当前文件已与快照目标一致 | 记 `unchanged`，不重写 |
| 原本不存在的文件在快照后被创建 | 回滚时删除；若此时路径是目录/链接则跳过 |
| 同一路径在多次快照出现 | 回滚时取目标快照及之后最早的前像 |
| 快照超过 100 个 | 保留最新 100 个，回收孤儿 blob |
| 并发工具调用/回滚 | 服务内部串行队列 |
| 只读/远程/全权会话调用回滚工具 | 分别 deny/deny/allow；workspace-write 默认 ask |
| 快照功能未启用或主进程无 handler | 路由返回 `{ok:true,skipped:true}` |

## 6. 验收标准与实施验证（2026-12-22）

- 3 个测试文件共 17 项（16 通过 + Windows 跳过 1 项符号链接用例）全部通过：
  - `fileSnapshotService.test.ts`、`dshFileHistoryTool.test.ts`、`dshFileSnapshotsPlugin.test.ts`。
- `npm run compile:electron`（tsc electron 工程）、`tsc --noEmit` 通过。
- 变更 TS 文件 ESLint（`--max-warnings 0`）通过。
- `npm run dsh:upgrade-check` 通过（12 个 LobsterAI 插件 verified，含 `lobster-file-snapshots`；bundle 63 个文件完整）。
- 说明：v1 通过模型工具 + 审批提供用户入口（“帮我撤销刚才的文件改动”）；独立设置页/会话菜单 UI 与消息回滚联动不在本次范围。
