# 上游合并说明

本文记录 LuxAI 与上游 `netease-youdao/LobsterAI`、`deepseek-ai/deepseek-harness` 的同步约定，便于后续合并时保持 branding、DSH 兼容和功能一致。

## 当前同步基线

- 上游 LobsterAI：`release/2026.12.18`，HEAD `0a1842b1`；已合并到本地 `main`（merge commit `fb779fd8a`）。
- 该基线包含上游 21 个已合并 PR；其中桌面/DSH 重点包括模型选择器 provider 分组、桌面 steer 恢复、子任务回复恢复、compaction 预算、远程身份密钥环和 artifact workspace 隔离。
- DSH runtime：`@deepseek-ai/dsh@0.3.0-rc.4`；补丁目录 `scripts/dsh-patches/0.3.0-rc.4/`。
- LuxAI 自有版本号保持 `2026.12.21`；后续升级版本时单独改，不要用上游的 `package.json` 版本覆盖。

## 品牌与兼容红线

- **桌面端与模型可见文案统一为 `LuxAI`**：persona、工具说明与错误、i18n、Office/Computer Use 提示、技能说明、starter prompt。
- **内部标识保持 `LobsterAI` / `lobsterai`**：preset id（`lobsterai`）、工具 id（如 `lobsterai_image_generate`）、协议/header、环境变量、存储与迁移路径、`@lobsterai/*` 包名、managed marker、接口域名。
- 移动端 `apps/*` 目前仍沿用上游项目/显示名与本地化，不纳入桌面品牌替换；如后续发布 LuxAI 移动端，单独处理 bundle/project 名与 UI 文案。
- `dsh-bundles/lobsterai-host/cordis.patch.yml` 保持 `id: lobsterai`、展示名 `name: LuxAI`，不要改动 telemetry/office/schedule 等禁用项。
- 上游 `specs/`、历史文档和内部测试路径中的 `LobsterAI` 可以保留；只改新增的用户/模型可见文案，不要全局批量替换。

## 合并步骤

1. 先提交或暂存工作区改动，保持工作区干净。
2. 拉取上游当前活跃的 `release/<date>` 分支（通常不是 `main`，`main` 可能尚未合入发布分支）：
   ```bash
   git fetch https://github.com/netease-youdao/LobsterAI.git refs/heads/release/<date>:refs/remotes/upstream/release/<date>
   git merge --no-ff refs/remotes/upstream/release/<date>
   ```
3. 解决冲突时优先保留本地 LuxAI 交互与品牌，再合入上游新增字段/行为。常见冲突点：
   - `src/renderer/components/ModelSelector.tsx`：保留本地底部 thinking/context 面板及 portal/浮层方案；合入上游 provider 分组、host 识别、模型元数据、footer 跳转。不要重新引入已移除的 hover card。
   - `src/renderer/components/cowork/CoworkPromptInput.tsx`：保留本地 `PromptSnowEffect`、stop 样式/portal；同时保留上游 `RecoveredSteers`。
   - `App.tsx`、`modelSettingsPersistence.ts`、`appConfigModels.ts`：同时保留本地 `thinkingConfig`/`requestCapabilities` 与上游 `providerHost`/`isUnnamedCustomProvider`/`contextWindow`/`maxTokens`。
   - `package.json`：保留 LuxAI 版本号和品牌字段，只取上游需要的脚本/依赖变更。
4. 合并后扫描新增行里的旧品牌，只处理用户/模型可见文案：
   ```powershell
   git diff --unified=0 <merge>^1 <merge> | Select-String '^\+.*LobsterAI'
   ```
5. 用真实 Node（本机为 `D:\nodejs\nodejs_22_x64\node.exe`，v24）执行 git hooks/构建，并清理 `ELECTRON_RUN_AS_NODE`、`NODE_OPTIONS`、`npm_config_node_options`、`LOBSTERAI_ELECTRON_PATH`；GitHub HTTPS 偶发连接超时，fetch/push 可重试。

## DSH 升级注意事项

1. 修改 `package.json` 的 `dsh.version`，并把仍需要的补丁复制到 `scripts/dsh-patches/<new-version>/`。
2. 检查 `scripts/build-dsh-runtime.cjs` 的 `PATCH_SENTINELS`；补丁目标改动时同步调整锚点。
3. 运行 `node scripts/dsh-runtime-host.cjs` 重建当前平台 runtime，然后执行 DSH 校验。
4. `0.3.0-rc.4` 的 `dsh-tool-bash` 将 `return defineTool(...)` 改为 `const tool = defineTool(...); return { ...tool, ... }`，因此 `05-bash-approval-workdir.cjs` 已适配为在 `tool` 上挂 symbol；`10-bind-bash-escalation.cjs` 继续复用该 symbol。
5. 只重建本地/安装包 runtime 时不会自动更新 `dsh.runtimes` 的远端归档 URL；发布独立 runtime 归档时再运行 `dsh:runtime:pack` / `dsh:runtime:url`。

## 提交前校验

```bash
npx tsc --noEmit
npm run compile:electron
node node_modules/vitest/vitest.mjs run
npm run dsh:runtime:verify
npm run dsh:upgrade-check
npm run dsh:e2e
npx eslint --ext ts,tsx --report-unused-disable-directives --max-warnings 0 --no-warn-ignored <改动的 TS/TSX 文件>
git diff --check
```

- 重点确认新增 UI 文案中英文都有对应 key，旧品牌没有回流。
- DSH runtime 或补丁有改动时，`dsh:runtime:verify`、`dsh:upgrade-check` 必跑；涉及主进程/内嵌 Host 时补跑 `dsh:e2e`。Windows 上首次跑 `dsh:e2e` 需先执行 `npm run setup:mingit -- --required`。
- Windows 非管理员/无 symlink 权限时，全量测试会有 `EPERM: symlink` 类失败；`LOCAL_PURE_BUILD=true` 还会使少数上游 hosted-account/cloud-sync 专用断言失败。用合并前的基线或目标测试隔离确认是否为本次引入。
- 合并后再打包时再执行对应 `dist:win:channel` 流程。
