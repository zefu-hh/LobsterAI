# Cowork 选中文本引用卡片与区域标注设计文档

## 1. 概述

### 1.1 问题/背景

原有 selected text 能力在输入区只显示 `N 个已选文本片段` 计数药丸，点击“添加到对话”后立即把片段放入草稿，问题写在主输入框里；没有可选评论、区域标注和就地编辑，交互与 Codex 的引用体验差距较大。

Codex 的交互是：选中文本 → 工具条“添加到对话” → 选区上方出现可选评论浮窗 → 确认后输入区出现紧凑引用卡片，同时在原文区域留下标注；点击标注可再次编辑/删除评论。

### 1.2 目标

1. 输入区引用卡片改为紧凑样式（宽度贴合内容，标题为评论，下面是引号引文摘要，`…` 菜单在卡片右侧）。
2. 点击“添加到对话”（或选中后按 Enter）先在选区上方弹出“添加可选评论…”浮窗，确认后才加入输入框草稿。
3. 确认引用后，assistant 消息的引用区域显示可点击的数字标注（不做区域高亮）；点击标注弹出编辑浮窗（评论输入框 / 删除 / 取消 / 保存）。
4. 移除选区工具条里的“发送”按钮，不再提供 Ctrl+Enter 直接发送。
5. 评论仍随片段保存、入模、历史展示和 Markdown 导出。
6. 不修改 SQLite schema，不修改 DSH 协议。

## 2. 用户场景

### 场景 1: 添加引用与可选评论

**Given** 用户在 assistant 消息中选中一段文本
**When** 点击“添加到对话”或按 Enter
**Then** 选区上方出现评论浮窗，原文对应位置显示数字标注
**When** 输入可选评论并点击确认（或按 Enter）
**Then** 输入区出现紧凑引用卡片，评论作为卡片标题，引文作为第二行摘要；标注保留在原文区域。

### 场景 2: 点击标注编辑

**Given** 原文区域已有引用标注
**When** 点击数字标注
**Then** 浮窗显示评论输入框、删除、取消、保存；保存后卡片标题更新，删除后卡片与标注一起消失。

### 场景 3: 输入区卡片编辑

**Given** 输入区已有引用卡片
**When** 点击卡片或 `…` 菜单中的“编辑”
**Then** 卡片进入编辑态：可修改评论、删除、取消或保存。

### 场景 4: 只有引用卡片时发送

**Given** 草稿中只有引用卡片（可带评论）且主输入为空
**When** 点击输入区发送按钮
**Then** 允许提交，片段与评论随消息保存并进入模型 prompt。

### 场景 5: 历史与导出

**Given** 消息带评论的引用片段
**When** 重新打开会话或导出 Markdown
**Then** 历史 badge 展开后优先显示评论作为标题，导出在引用块前输出评论。

## 3. 功能需求

### FR-1: Snippet 评论与偏移

- `CoworkSelectedTextSnippet` 新增可选 `comment?: string`，上限 500 字符；normalize 时剔除 NUL、trim、截断到上限；空评论不写入对象。
- 新增 snippet 时记录 `startOffset` / `endOffset`（assistant 消息投影文本中的偏移），用于渲染原文标注；旧数据无偏移时按文本后备查找。
- 重复判断仍基于 `sourceType + sourceId + text`，不受评论影响。
- 不修改 SQLite schema，仍存于 `cowork_messages.metadata.selectedTextSnippets`。

### FR-2: Prompt 序列化

`buildSelectedTextPromptSection()` 在 excerpt 标题/source path 之后、引用正文之前输出单行 `User comment: ...`；原有 `> ` 引用前缀和不可信引用提示保持不变。

### FR-3: 选区入口与评论浮窗

- `SelectedTextActionToolbar` 仅保留“添加到对话 (Enter)”和“在侧边聊天中提问”，移除“发送”。
- 点击“添加到对话”或选中后按 Enter 打开 `SelectedTextCommentPopover`：占位符“添加可选评论…”，确认按钮（勾选图标）；Enter 确认，Esc/点击外部取消。
- 确认后创建 snippet，经 `addSelectedTextSnippetToDraft()` 校验写入草稿；失败时保留浮窗并 toast。

### FR-4: 引用卡片（输入区）

- 卡片宽度贴合内容（最大 340px），左侧图标，标题为评论（无评论时回退来源标题/“已选文本”），第二行为引号包裹的引文摘要，右侧 `…` 菜单提供编辑/移除。
- 编辑态紧凑显示：评论输入框、引文摘要、垃圾桶、取消、保存；Enter 保存，Esc 取消。
- 多条卡片换行排列，最高 140px 内部滚动。

### FR-5: 原文区域标注

- assistant 消息渲染时，根据草稿中属于该消息的 snippets 解析文本范围（优先 `startOffset`/`endOffset`，否则按去空白文本搜索）；**不对选中区域做持久高亮**，只在范围末尾渲染蓝色数字圆形标注。
- 点击数字标注（`data-cowork-selected-text-annotation`）打开编辑浮窗：评论输入框、垃圾桶、取消、保存。
- 编辑浮窗保存/删除通过回调更新草稿 snippets；输入区卡片与原文标注双向同步。
- 评论浮窗打开期间，选区以临时标注（`PENDING_SELECTED_TEXT_ANNOTATION_ID`）形式显示数字标注，不额外高亮原文。
- 标注随草稿存在：发送成功后草稿清空，标注消失；未发送前切换卡片/删除卡片同步更新。

### FR-6: 仅片段提交

- `CoworkPromptInput` 的 `canSubmit`、普通提交、排队 follow-up 提交以及空内容校验均将 `selectedTextSnippets.length > 0` 视为有效内容。
- 发送成功后清空草稿；失败保留草稿。

### FR-7: 展示与导出

- `SelectedTextSnippetBadge`（历史消息 / 侧聊）popover 优先显示评论标题。
- Markdown 导出在引用正文前输出 `**评论**`；JSON 导出自动保留完整 metadata。
- i18n 新增 zh/en：`coworkSelectedTextConfirmComment`、`coworkSelectedTextReference`、`coworkSelectedTextCommentPlaceholder`。

## 4. 实现文件

| 文件 | 变更 |
|------|------|
| `src/shared/cowork/selectedText.ts` | comment 字段、上限常量、normalize、prompt 序列化 |
| `src/renderer/components/cowork/SelectedTextReferenceCards.tsx` | 紧凑引用卡片列表与编辑态 |
| `src/renderer/components/cowork/SelectedTextCommentPopover.tsx` | 选区上方可选评论浮窗（图4） |
| `src/renderer/components/cowork/selectedTextAnnotations.ts` | 文本偏移/范围解析 |
| `src/renderer/components/cowork/selectedTextPresentation.ts` | 标题/引文预览/评论更新辅助 |
| `src/renderer/components/cowork/CoworkPromptInput.tsx` | 卡片接入、仅片段提交校验 |
| `src/renderer/components/cowork/CoworkSessionDetail.tsx` | 评论浮窗流程、标注映射与回调、移除发送 |
| `src/renderer/components/cowork/SelectedTextActionToolbar.tsx` | 移除发送按钮 |
| `src/renderer/components/cowork/AssistantTurnBlock.tsx` | 透传标注与编辑回调 |
| `src/renderer/components/cowork/AssistantMessageItem.tsx` | 数字标注、编辑浮窗（图5） |
| `src/renderer/services/i18n.ts` | zh/en 文案 |
| 测试文件 | 共享 normalize/prompt、工具条、评论浮窗、卡片、标注偏移解析、导出 |

## 5. 边界情况

| 场景 | 处理方式 |
|------|----------|
| 评论为空 | 不写入 comment；卡片回退来源标题/“已选文本” |
| 评论过长 | 输入框 maxLength=500；normalize 截断 |
| 跨段落选区 | 偏移校验忽略空白，使用记录的 DOM 文本偏移 |
| 旧数据无偏移 | 按去空白文本在消息投影文本中查找 |
| 消息 DOM 重渲染 | ResizeObserver + effect 重新测量范围与标注位置 |
| 标注存在时点击输入区卡片 | 卡片编辑更新 comment，标注标题同步 |
| 标注存在时删除卡片 | 标注消失 |
| 重复片段 / 超限 | 沿用原有校验与 toast |
| 流式运行中发送 | 走现有 follow-up 队列，保留 snippets 与 comment |
| 提交失败 | 片段保留在草稿，可调整后重发 |
| 导出会话图片 | 不传入标注映射，避免标注进入导出图 |
| artifact 选区 | 仍通过 composer 卡片编辑与发送；原文标注仅覆盖 assistant 消息 |
| 历史旧数据且无 comment | 正常渲染，无迁移 |

## 6. 验证

- `npm test -- selectedText SelectedTextActionToolbar SelectedTextCommentPopover SelectedTextReferenceCards selectedTextAnnotations sessionExport`
- `npm test -- AssistantTurnBlock`
- `npx tsc --noEmit`
- 对修改文件执行 ESLint（`--max-warnings 0`）
- `npm run build`
- 手动验证：添加评论浮窗、卡片紧凑样式、数字标注与点击编辑、删除同步、Enter/Esc、历史 badge、导出。
