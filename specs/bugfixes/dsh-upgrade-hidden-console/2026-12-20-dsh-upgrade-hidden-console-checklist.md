# DSH 版本升级与 Windows 隐藏控制台补丁维护清单

| 项目 | 内容 |
|---|---|
| 状态 | 操作清单，供每次升级 DSH 版本时照着执行 |
| 适用版本 | DSH `0.3.0-rc.3` 及后续版本 |
| 背景来源 | 用户反馈「执行命令时频繁弹出 cmd.exe 黑窗」排查结论 |
| 环境前提 | Node `>=24.22.3 <25`、npm `>=11.17.0 <12`（见根 `AGENTS.md`） |

## 1. 为什么需要这份清单

LobsterAI 的运行时 DSH 是从 npm 拉取的第三方包，不维护源码副本。每次升级 DSH 版本，
第一方为 DSH 打的修复补丁不会自动继承——补丁按**精确版本号**分目录存放，升版本必须人工迁移。
漏带补丁会让已修复的问题（例如 Windows 上弹出的控制台黑窗）悄悄回归，而且因为构建脚本
对生成产物做了幂等缓存，问题可能在打包后才暴露。

本清单把「升级一个 DSH 版本」的完整动作和两道自动防漏门禁固化下来。

## 2. 背景：cmd.exe 黑窗的根因（决定补丁要不要继续带）

弹窗**不是** LobsterAI 自身 `child_process` 调用造成的。第一方所有 Windows 子进程调用都带
`windowsHide: true`（`src/main/skills/skillManager.ts` 的 `WINDOWS_HIDE_SCRIPT` 全局 shim 等）。

根因在打包的 DSH 运行时：它绕过 Node `child_process`，用 koffi 直接调 Win32
`CreateProcessW` / `CreateProcessAsUserW` 启动子进程（`vendor/dsh-runtime/<target>/node_modules/@deepseek-ai/dsh-win32-process/lib/index.js`）：

| 路径 | 启动方式 | 隐藏手段 | 是否弹窗 |
|---|---|---|---|
| `spawnCurrentTokenJobProcess`（约 :710） | `CreateProcessW`，current token | `CREATE_NO_WINDOW (0x08000000)`（补丁已加） | 否 |
| `spawnInheritedJobProcess`（约 :699） | `CreateProcessAsUserW`，受限令牌 | 仅 `creationFlags=4`，无 `CREATE_NO_WINDOW` | 默认预设下会弹 |
| `spawnPipedProcess`（约 :441-464） | `CreateProcessAsUserW`，受限令牌 | 仅 `STARTF_USESHOWWINDOW + SW_HIDE` | 默认预设下会弹 |
| 交互式终端（ConPTY，`dsh-subprocess-local/lib/index.js` 约 :1655） | node-pty `useConptyDll: true` | 未纳入现有补丁 | 视终端环境 |

`workspace-write` / `read-only` 权限预设走沙箱受限令牌（`dsh-sandbox-windows-acl`），命中后两条
路径；`danger-full-access` 走已打补丁的 current-token 路径。Windows 11（23H2+，控制台移交给
Windows Terminal）下 `SW_HIDE` 隐藏控制台不可靠，于是弹出空白黑窗。

**关键约束**：DSH 明确记录受限令牌下加 `CREATE_NO_WINDOW` 会触发 `STATUS_DLL_INIT_FAILED`
导致子进程崩溃（`dsh-win32-process` 的 `src/process.ts:451-464` 注释、
`dsh-sandbox-windows-acl/lib/types-DXWX0PXB.js:1181-1183`）。因此受限令牌路径不能照搬
current-token 路径的改法，需单独设计并在真机验证。

**复现判别**：把会话切到 `danger-full-access` 不弹、`workspace-write` 弹，即可确认是此问题。

## 3. 每次升级 DSH 版本的可执行清单

### 3.1 升级前

1. 确认系统工具链满足环境前提（`node -v`、`npm -v`）。注意：在 LobsterAI 会话内 `node -v`
   可能返回 Electron 内嵌 Node（`ELECTRON_RUN_AS_NODE=1`），需在普通终端确认本机独立 Node。
2. 确定目标版本，例如从 `0.3.0-rc.3` → `0.4.0`。
3. 记录当前补丁清单：`Get-ChildItem scripts/dsh-patches/<当前版本>`，作为迁移基线。

### 3.2 改版本与迁移补丁

4. 改 `package.json` 的 `dsh` 块：`version`（精确版本）、`npm`、`pnpm`（pnpm 必须精确 pin）。
   升级文档见 `CONTRIBUTING.md` 的「DeepSeek Harness runtime」小节。
5. 新建补丁目录 `scripts/dsh-patches/<新版本>/`，把上一版本目录整体复制过来：
   ```
   Copy-Item -Recurse scripts/dsh-patches/<旧版本>/* scripts/dsh-patches/<新版本>/
   ```
6. 逐个补丁在新版本上复核：`PATCH_SENTINELS` 里的 `expect` 字符串是否仍能匹配。上游重构
   移动了目标代码时，补丁会打空、落地校验会失败，需要更新补丁内容和 sentinel 的 `expect`。
7. **特别复核 Windows 隐藏补丁** `12-win32-job-no-console.cjs`：确认受限令牌路径和 ConPTY
   路径的处理是否与新版本源码匹配；上游若原生修复，应删除该补丁及其 sentinel（见 5.2）。

### 3.3 两道自动门禁（升级必须同时满足）

补丁目录与 sentinel 是**双向强绑定**，由 `scripts/build-dsh-runtime.cjs` 强制校验（约 :407-415）：

- 版本目录里**每个** `*.cjs` / `*.mjs` 补丁都必须在 `PATCH_SENTINELS` 里有对应条目，否则
  构建直接 `fail('Missing PATCH_SENTINELS check for ...')`。
- `PATCH_SENTINELS` 里声明的每个补丁都必须在版本目录里存在，否则
  `fail('Missing required DSH <version> patch: ...')`。

补丁应用后还有落地校验 `assertPatchesLanded()`（约 :619、:741-758）：逐个检查 sentinel 字符串
出现次数必须等于 `occurrences` 或不小于 `minOccurrences`，否则 `fail('Patch ... did not land')`。

因此「新增补丁忘加 sentinel」或「删补丁忘删 sentinel」都会在构建阶段立即报错，不会静默发布。

### 3.4 构建与验证

8. 构建目标平台运行时（会自动拉取 pin 的 npm 包、打补丁、裁剪冗余原生包）：
   ```
   npm run dsh:runtime:host            # 按当前平台选择并构建
   npm run dsh:runtime:win-x64         # Windows 显式构建（见 package.json scripts）
   ```
   若命中幂等缓存但改过补丁，用 `DSH_FORCE_BUILD=1` 强制重建。换源用 `DSH_NPM_REGISTRY`。
   构建产物在 `vendor/dsh-runtime/<target>/`，并由 `sync-dsh-runtime-current.cjs` 同步到
   `vendor/dsh-runtime/current`。构建信息（含 `patchHash`）写入 `runtime-build-info.json`。
9. 三道验证门禁全部通过：
   ```
   npm run dsh:runtime:verify   # Electron-as-Node 启动 DSH，检查 web/RPC 接口
   npm run dsh:upgrade-check    # 校验裁剪包、遥测禁用守卫、bundle、RPC、补丁 marker
   npm run dsh:e2e              # 检查内嵌 Electron host、auth RPC、profile 隔离
   ```
   `dsh-upgrade-check.cjs`（约 :130-146）对一批第一方 bundle 补丁做独立 marker 检查，marker
   缺失会 `fail` 并提示上游改名/删除，需同步更新 `cordis.patch.yml`。
10. Windows 真机复现：默认 `workspace-write` 预设下执行若干条 shell 命令，确认不再弹出
    cmd.exe 黑窗；再切 `danger-full-access` 对照。
11. 打包门禁：`dist:win` 会触发 `dsh:runtime:win-x64`、`verify:installer-patches`、
    `build:selection-hook`、`setup:python-runtime`；macOS `predist:mac` 会跑 `dsh:upgrade-check`。

## 4. 本次 Windows 隐藏补丁的维护要点

- 不要在 `vendor/dsh-runtime/` 里直接改文件：它是生成产物，构建时会被覆盖。修复一律落在
  `scripts/dsh-patches/<version>/` 的版本化补丁里。
- 现有 `12-win32-job-no-console.cjs` 只覆盖 current-token Job 路径；其注释原话：
  `Restricted-token jobs and ConPTY have separate launch requirements.`（作者已知两条路径未覆盖）。
- 受限令牌路径的正确修复不能加 `CREATE_NO_WINDOW`（会崩）。候选方向（需真机验证后选择）：
  创建进程后对 conhost 窗口 `ShowWindow(SW_HIDE)`、调整 STARTUPINFO 组合、或改用对受限令牌
  安全的隐藏方式；ConPTY 路径单独评估。
- 若上游 DSH 某版本原生加了窗口隐藏，补丁会打空 / sentinel 次数对不上，构建报错提醒你移除
  该补丁及其 sentinel——不会静默重复打。

## 5. 附录

### 5.1 关键文件索引

| 文件 | 作用 |
|---|---|
| `package.json` 的 `dsh` 块 | pin DSH 版本、npm 包、pnpm 版本 |
| `scripts/dsh-patches/<dsh.version>/` | 按版本存放的 DSH 补丁 |
| `scripts/build-dsh-runtime.cjs` | 构建、应用补丁、`PATCH_SENTINELS`、`assertPatchesLanded` |
| `scripts/dsh-upgrade-check.cjs` | 升级门禁：裁剪包、遥测守卫、bundle marker、RPC |
| `scripts/verify-dsh-runtime.cjs` | 运行时启动与接口校验 |
| `scripts/e2e-dsh-foundation.cjs` | 内嵌 host、auth RPC、profile 隔离校验 |
| `src/main/skills/skillManager.ts` | 第一方 `windowsHide` 全局 shim（非弹窗来源） |
| `specs/bugfixes/windows-installer-hidden-helper-console/2026-09-02-...design.md` | 安装器侧同类问题：Win11/WT 下 `SW_HIDE` 不可靠，`CREATE_NO_WINDOW` 才是正解 |

### 5.2 上游是否已修复的判断

sentinel `12-win32-job-no-console.cjs`（`build-dsh-runtime.cjs` 约 :226-229）的 `expect` 为
`1028 | 0x08000000, environment`，`occurrences: 1`。若上游原生修复导致该字符串消失或重复，
落地校验立即失败——这是「该移除补丁了」的信号，而不是构建环境故障。
