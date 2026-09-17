# 「自定义研究」入口迁移到采集页

- 日期：2026-09-17
- 分支：`worktree-feat+ingest-research-topic-entry`
- 相关代码：`src/app/(app)/_components/ingest-workbench.tsx`、`src/components/health/{health-view,research-brief-dialog}.tsx`、`src/lib/i18n/messages/{zh-CN,en}.ts`
- 前置 spec：[`2026-09-07-research-brief-dialog.md`](./2026-09-07-research-brief-dialog.md)（提示词弹窗与 prompt source 的来历）

## 目的

现状「自定义研究」是 Health 页工具栏上的一个按钮：展开一个主题输入框 → 弹提示词弹窗 → 不勾联网入队 prompt ingest job，勾联网入队 research job 走候选审批链。

这个入口放错了页面。Health 的心智是「体检发现问题 → 处置」，而「我想让知识库多一个主题」是**主动采集**，与文件 / 文本 / URL 三种采集是同一件事——差别只在来源文本由模型按简报自写。放在 Health 里用户找不到，也让 Health 工具栏多背一套与体检结果无关的状态。

改法：采集页 `IngestWorkbench` 新增第四个 Tab「研究主题」，Health 上的入口连同其专属状态一并删除。

## 约束

### 已定的决策（盘问结论）

1. **迁移范围：只搬「提示词采集」，联网链留在 Health**。采集页入口确认后只入队 prompt ingest job。research job → 候选弹窗 → 取文 / 登录 / 重试 → `awaiting-ingest` 确认 → 多源 ingest 这整条状态机仍只在 `health-view.tsx`，由缺口逐条 / 待办 / 批量研究三个入口触发，不动。
2. **采集页弹窗里「联网搜索」彻底隐藏**。`ResearchBriefDialog` 新增 `allowWebSearch` 开关（默认 `true`，Health 行为不变），采集页传 `false`：不渲染勾选框与联网提示，确认按钮固定为「按提示词采集」。不做「勾联网跳转 Health」。
3. **交互形态：第四个 Tab + 复用弹窗**。Tab 内只有一个主题输入框；底部「开始采集」按钮在该 Tab 下的动作是打开 `ResearchBriefDialog`（同步调 `POST /api/research/brief` 生成、可编辑、失败可手写）；确认后入队并与其他 Tab 一样切换到任务详情视图。
4. **Health 彻底删掉入口**：按钮、展开表单、`researchComposerOpen` / `topicInput` 状态，以及只被它们使用的四条文案（`health.customResearch`、`health.topicPlaceholder`、`health.researchTopic`、`health.action.startResearch`）。`ResearchOrigin` 的 `'manual'` 值保留——恢复非 findings 来源的 research run 时仍用它归类错误提示。

### 技术约束

- **Tab 值** `'research'`；`mode` 联合类型扩为 `'file' | 'text' | 'url' | 'research'`。`reset()` 回到 `'file'` 并清空主题。
- **主题输入**：`Input`，`maxLength = MAX_PROMPT_TOPIC_LENGTH`（500，来自 `prompt-ingest-service.ts`，需 `import type`-安全地从 `@/lib` 侧暴露或直接在 `src/lib/research-plan.ts` 定义并由 service 复用，避免客户端 import `server-only` 模块）。`canStart` 在该 Tab 下为主题非空。
- **弹窗状态**放在采集页自己的 hook `useResearchBriefDraft`（`src/app/(app)/_components/use-research-brief-draft.ts`），不从 health-view 抽共用：health-view 的 `openBriefDialog` 绑着 finding / sessionStorage / 批量行内状态，两边只有「生成 + 编辑 + 确认」三步同形，抽共用的收益不抵耦合。hook 契约：
  - `open(topic)`：打开弹窗，`generating = true`，请求 `POST /api/research/brief { subjectId, topics: [topic] }`；成功填入 `briefs[0]`，失败置 `generationError` 且文本框留空可手写。用 generation 计数丢弃过期响应（同 health-view 做法）。
  - `setBrief` / `close` / `confirm()`。`confirm` 请求 `POST /api/ingest { subjectId, prompt: brief, topic }`，成功返回 `{ jobId, sourceId }`，hook 关闭弹窗并把 `jobId` 交回；失败把错误文案交回、弹窗保持打开且 `confirming` 复位（用户可改后重试或关闭）。
  - `subjectId` 取自 `useUIStore.getState().currentSubjectId`，与其他三个 Tab 的取法一致；为空时与 text 模式一样不传该字段，由服务端按 cookie 解析。
- **入队后的呈现**与 text 模式一致：`queuedTask(jobId, topic)` 进 `tasks` 并选中、`dispatchJobStarted({ type: 'ingest', label: topic })`，切到 `IngestTaskDetail` 实时视图。
- **弹窗挂载**走 `OverlayPortal`（Health 侧同款，避免被滚动容器与 `space-y` 顶偏）。
- **错误呈现**：生成失败在弹窗内（既有 `generationError`）；确认失败在弹窗内新增一行错误文案（`ResearchBriefDialog` 新增可选 `confirmError: string | null`），不关弹窗。
- **i18n** 新增 `ingest.research`（Tab 名「研究主题」）、`ingest.researchTopicPlaceholder`、`ingest.researchTopicLabel`、`ingest.researchHint`（说明会先生成可编辑提示词，由模型按提示词撰写）、`ingest.error.topicRequired`、`ingest.error.briefConfirm`。zh-CN 与 en 同步；`i18n.test.ts` 的键一致性检查须通过。
- **契约不变**：`/api/research/brief`、`/api/ingest` 的 prompt 分支、prompt source 形态、ingest job 参数全部不动。

## 成功标准

### 行为

1. 采集页 Tab 栏为「文件 / 文本 / URL / 研究主题」；选「研究主题」显示主题输入框与一句说明；主题为空时「开始采集」禁用。
2. 输入主题点「开始采集」：弹出提示词弹窗，显示「正在生成提示词…」，几秒后填入生成的简报，可编辑；弹窗里**没有**「联网搜索」勾选框；确认按钮文案为「按提示词采集」。
3. 生成失败：弹窗显示失败提示，文本框为空可手写，有文本后可确认。
4. 确认成功：弹窗关闭，页面切到任务详情实时视图，任务名为主题；JobsPanel 出现一个 ingest job；来源页多一条「提示词采集」来源，正文即确认的简报。
5. 确认失败（如 4xx）：弹窗保持打开、显示错误、可修改后重试或关闭。
6. Health 页工具栏不再有「自定义研究」按钮；缺口逐条「研究」、待办「研究」、批量研究行为与迁移前一致，弹窗仍有「联网搜索」勾选框。
7. 文件 / 文本 / URL 三个 Tab 行为不变。

### 不做

- 不搬联网研究链；采集页不出现候选弹窗、取文确认等 UI。
- 不在采集页弹窗里提供「联网」跳转。
- 不改 `/api/*` 契约、不改 prompt source 与 ingest job 参数。
- 不把 Health 的 `openBriefDialog` 抽成共享 hook。

### 验证

- `npx vitest run src/components/health/__tests__ src/app/\(app\)/_components/__tests__ src/lib/i18n/__tests__`
- `npx vitest run`（全量回归）
- `npm run lint` / `npx tsc --noEmit`
- 真实环境：采集页「研究主题」输入主题 → 弹窗生成 → 确认 → 任务详情视图 → 来源页出现提示词来源；Health 页无「自定义研究」按钮，缺口逐条「研究」弹窗仍有联网勾选框。

## 契约变更

| 位置 | 变更 |
|------|------|
| `ResearchBriefDialogProps` | + `allowWebSearch?: boolean`（默认 `true`）；+ `confirmError?: string \| null` |
| i18n | − `health.customResearch` / `health.topicPlaceholder` / `health.researchTopic` / `health.action.startResearch`；+ `ingest.research*` 与两条 `ingest.error.*` |
| HTTP API | 无 |

## 取舍记录

- **为什么不把联网链一起搬**：那条链（research job、候选弹窗、取文、授权、`awaiting-ingest` 确认、多源 ingest）的状态机全在 2320 行的 health-view 里，搬走等于先做一次大抽取；而采集页的语义是「立即采进来」，候选审批流程与之不合。Health 三个基于 finding 的入口已经覆盖联网研究的需求。
- **为什么彻底隐藏而不是跳转 Health**：跳转要跨页携带 topic + 已编辑 brief，容易丢；且用户在采集页的预期是提交后立刻有任务，跳到另一页再走审批流会打断。
- **为什么不抽共享 hook**：两处只有三步同形，health-view 那份绑着 finding、sessionStorage、批量行内状态与 origin 校验；强行共用会让采集页背上不需要的参数。采集页自己的 hook 不到百行。

## 实现偏差记录

- `MAX_PROMPT_TOPIC_LENGTH` 按 spec 下沉到 `src/lib/research-plan.ts`，`prompt-ingest-service.ts` 改为 re-export 同名常量，服务端调用方零改动。
- hook 落点与命名同 spec（`src/app/(app)/_components/use-research-brief-draft.ts`）；额外处理了「确认请求期间弹窗被关闭 / 重开」——按生成代数判定，过期的确认结果不再写回状态、也不回调 `onQueued`。
- 主题输入框支持回车提交（IME 组合中不触发），spec 未提；与文本 / URL Tab 底部按钮的语义一致。
- Health 侧未新增 `manual` 分支的死代码清理之外的改动；`startPromptIngest` / `startResearch` 仍接受 `source: 'manual'`，由 backlog 与 run 恢复路径使用。

## 评审处置

干净上下文子代理基于 `main..HEAD` 的 diff 与本 spec 独立评审（2026-09-17）：无 Critical，1 Important，5 Minor。逐条对照代码库验证后处置如下：

| 档 | 发现 | 处置 |
|----|------|------|
| Important | 主题框回车只判 `isComposing`，未复用 `lib/keyboard.ts::isImeComposing`（Safari 在 compositionend 后仍派发 `isComposing=false`、`keyCode=229` 的 Enter），中文用户选词按 Enter 会误弹窗并发 brief 请求 | **已修**：改用 `isImeComposing(e)`，与 chat-interface / save-to-wiki-button / settings-rows 同源；补测试锁定 keyCode 229 与 isComposing 两种 Enter 都不提交 |
| Minor | `allowWebSearch=false` 时 `webSearch` / `onWebSearchChange` / `webSearchConfigured` 仍必填，采集页要传三个哑值 | **已修**：三项改为可选并给默认值，Health 调用处不变 |
| Minor | 工作台测试缺口：回车提交与 IME、`reset()` 回「文件」Tab 且主题清空、空白主题回车的 `topicRequired` 告警 | **已补**三条用例；SSE mock 状态改为可控以覆盖任务完成后的「继续采集」 |
| Minor | `research-plan.test.ts` 断言常量等于 500 是纯实现细节测试 | **已删**；改在 `api/ingest` 路由测试补「501 字主题 → 400」的行为断言（`workflow-tools.test.ts` 已有同上限的聊天路径断言） |
| Minor | hook 确认成功但生成代数已变（仅组件卸载能触发——`confirming` 期间关闭 / 取消 / 遮罩点击都被禁用且无 Escape）时结果整体丢弃，job 已入队却不派发 `dispatchJobStarted`，JobsPanel 只能靠轮询迟到看到 | **记录为已知边界**，不改：触发条件是确认请求在途时导航离开采集页；JobsPanel 的 active-jobs 轮询会兜住，且 `onQueued` 里的 `setTasks` 在已卸载组件上调用没有意义。若日后要精确，应把 `dispatchJobStarted` 从 `onQueued` 拆出在 hook 内无条件派发 |
| Minor | 切换 Tab 时 `error` 不清空，研究 Tab 报 `topicRequired` 后切到「文本」错误仍挂着 | **记录**：与文件 / URL Tab 既有行为一致，不属本次回归；单独议题 |

## 验证记录

2026-09-17 以 `--no-ff` 合并到 main（merge commit `26a0fb71`，含 8 个提交），在合并结果上重跑：

- `npx vitest run`：379 文件 / 3631 用例全绿，退出码 0
- `npx tsc --noEmit`：退出码 0
- `npm run lint`：本次改动文件零警告；仓库既有警告与本次无关

真实环境走查未做（Nick 选择直接合并）；成功标准中的行为项由 jsdom 组件测试锁定，来源页「提示词采集」来源与 JobsPanel 的呈现沿用 2026-09-07 已验证的 prompt ingest 路径。
