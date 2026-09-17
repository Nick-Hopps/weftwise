# Plan：「自定义研究」入口迁移到采集页

- spec：[`docs/specs/2026-09-17-ingest-research-topic-entry.md`](../specs/2026-09-17-ingest-research-topic-entry.md)
- 分支：`worktree-feat+ingest-research-topic-entry`
- 每个任务：先写失败测试 → 实现 → 该任务的测试通过 → 一个提交。

## 任务

### T1 常量下沉：`MAX_PROMPT_TOPIC_LENGTH` 移到 `src/lib/research-plan.ts`

- 测试：`src/lib/__tests__/research-plan.test.ts` 断言导出值 500；`prompt-ingest-service` 既有测试不变。
- 实现：`research-plan.ts` 定义并导出；`prompt-ingest-service.ts` 改为 `export { MAX_PROMPT_TOPIC_LENGTH } from '@/lib/research-plan'` 风格复用（保留服务端既有导出名以免改调用方）。
- 目的：客户端 Input 的 `maxLength` 不 import `server-only` 模块。

### T2 `ResearchBriefDialog` 新增 `allowWebSearch` 与 `confirmError`

- 测试：`src/components/health/__tests__/research-brief-dialog.test.ts` 新增两例：
  - `allowWebSearch=false` 时无 checkbox、无联网提示，确认文案为「按提示词采集」（即使父级传 `webSearch=true`）；
  - `confirmError` 非空时渲染 `role="alert"` 文案。
- 实现：两个可选 prop，默认行为不变。

### T3 采集页 hook `useResearchBriefDraft`

- 文件：`src/app/(app)/_components/use-research-brief-draft.ts`
- 测试：`src/app/(app)/_components/__tests__/use-research-brief-draft.test.tsx`（jsdom + `renderHook`，mock `apiFetch`）：
  - `open(topic)` 立即 `generating=true`，brief 接口返回后填入 `briefs[0]`；
  - brief 接口失败 → `generating=false`、`generationError` 非空、brief 为空；
  - 过期响应丢弃（先 open A 再 open B，A 的响应后到不覆盖 B）；
  - `confirm()` 成功 → 调 `/api/ingest` 带 `{ prompt, topic, subjectId }`，返回 jobId 并关闭；
  - `confirm()` 失败 → 弹窗保持、`confirmError` 非空、`confirming=false`。
- 实现：状态 `{ topic, brief, generating, generationError, confirming, confirmError } | null`，generation 计数，`subjectId` 取 `useUIStore.getState().currentSubjectId`。

### T4 采集页第四个 Tab「研究主题」

- 测试：`src/app/(app)/_components/__tests__/ingest-workbench-research.test.tsx`（jsdom，mock `next/navigation`、`apiFetch`）：
  - Tab 栏含「研究主题」；切换后显示主题输入框、说明文字，主题为空时「开始采集」禁用；
  - 输入主题点开始 → 出现弹窗（`role="dialog"`）、无「联网搜索」勾选框；
  - brief 回来后点「按提示词采集」→ `/api/ingest` 被调、随后渲染任务详情视图（任务名为主题）。
- 实现：`mode` 联合类型加 `'research'`；`handleStart` 在该 Tab 下调 `draft.open(topic)`；`OverlayPortal` 挂弹窗；确认成功走 `queuedTask` + `dispatchJobStarted`；`reset()` 清主题。
- i18n：新增 `ingest.research` / `ingest.researchTopicPlaceholder` / `ingest.researchTopicLabel` / `ingest.researchHint` / `ingest.error.topicRequired` / `ingest.error.briefConfirm`，zh-CN 与 en 同步。

### T5 Health 删除入口

- 测试：`health-view-brief.test.tsx` 新增一例：渲染 Health 后不存在「自定义研究」按钮；既有用例全绿。
- 实现：删按钮、表单、`researchComposerOpen` / `topicInput`、无用 import（`Search`/`ChevronDown`/`Input` 若无他处引用）；删四条 i18n（zh-CN + en）。`ResearchOrigin['manual']` 保留。
- 验证 `ui-coverage.test.ts`、`i18n.test.ts` 通过。

### T6 文档同步

- `src/app/CLAUDE.md`（采集页 Tab 描述）、`src/components/CLAUDE.md`（health 模块不再有自定义研究入口、`ResearchBriefDialog` 新 prop）、`CHANGELOG.md` 追加一行、`docs/TOUR.md` / `README.md` 若提及则同步；spec 回填实现偏差。

### T7 全量验证 + 评审

- `npx vitest run`、`npm run lint`、`npx tsc --noEmit`。
- 派干净上下文子代理按 commit 范围评审（只给 spec 与 diff）；Critical / Important 修复，Minor 记 spec。
- 真实环境走查（需 Nick 配合或本地 `npm run dev`）。
