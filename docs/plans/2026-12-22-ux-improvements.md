# 三档体验改进实施计划（P0 / P1 / P2）

- **规格**：`docs/specs/2026-12-22-ux-improvements.md`
- **基线**：`d7083130`（main）；分支 `feat/ux-improvements`
- **原则**：每个任务先用失败测试复现，再最小实现；按 Batch 提交；同步维护 `zh-CN.ts` / `en.ts`；零新增 DB 迁移、零新增 LLM 调用。

## 不变量清单

- 采集隔离：切篇占位保留 `selected` 但清空 `body/headings/images/sources/links`；跨 attempt / URL 重抓 / 空目录 / 慢请求乱序规则不变。
- 阅读坐标：高亮/批注跳转只改滚动与一次性 CSS class/outline，不改正文文本 DOM；`selectionBlocks` offset 不变。
- `renderMarkdown` 能力隔离：`<QuizBlock>` 不依赖 React Query；编辑器预览等非阅读语境不出现判分/练习交互。
- 多语言：新 key 同步 zh-CN 与 en；无障碍（aria、键盘、IME、reduced-motion）与 390px–1440px 视口无溢出。

## Batch 1（P0-1 + P0-2）

### T1.1 P0-1 首页「该复习了」链接（`due-for-review.tsx`）
- 先写测试：嵌套 slug 分段编码 + `?s=<subjectSlug>`，缺 subjectSlug 时退化为分段编码路径。
- 抽取/复用分段编码 helper（`padding` 到 `src/lib/subject-nav.ts` 或组件内导出纯函数），`DueForReview` 接收/读取 `subjectSlug`。
- `page.tsx` 透传 `subjectSlug={subject.slug}`。

### T1.2 P0-2 变体练习公式渲染与历史自评回显
- 测试先行：
  - `renderMarkdown` 的 quiz 变体题干/答案使用富文本渲染回调（`$$…$$` / `$…$` 渲染为 `.katex`），且不传 `interactive` / `selectionBlocks`。
  - `WikiReadingView` 读取 `GET /api/mastery?slug=` 一次（共享缓存键 `['mastery', subjectId, slug]`），把匹配 `anchor`/`questionFingerprint` 的最近自评透传给 `QuizBlock`；练习块显示「上次自评」只读标签；自评保存后 `onRecorded` 失效 `['mastery', subjectId, slug]` 与 `['mastery-due', subjectId]`。
- 实现：
  - `QuizInteractiveContext` 增加 `renderRichText?: (text: string) => ReactNode` 与 `previousGrade?: { outcome: 'correct'|'wrong'; at: string } | null` 及 `onRecorded?: () => void`（可选，非阅读语境不传）。
  - `markdown-client.ts` 构造 interactive 时注入 `renderRichText = (text) => renderMarkdown(text, undefined, { math: true })`（不传 interactive/selectionBlocks/headingAnchors）；`QuizBlock` 对原题也显示历史自评（原题锚点为 `quizId`，变体锚点为 `variant:<parent>:<fnv>`），`Practice` 渲染题干/答案用 `renderRichText`，无回调时回退 `whitespace-pre-wrap` 纯文本。
  - `useAppendEvidence` 结果成功时调用 `onRecordedRef`；`Grade` 通过 `interactive.onRecorded` 触发失效（`useQueryClient` 只在 `WikiReadingView` 中）。
  - `WikiReadingView` 用 `useQuery(['mastery', subjectId, slug])` 拉 `GET /api/mastery?slug=`，仅非 meta/有 subjectId 时启用；从 `recent` 中筛 `kind in ('quiz-correct','quiz-wrong')`、按 `anchor` 或 `detail.questionFingerprint` 最近匹配；传给 `interactive`。

## Batch 2（P0-3 + P0-4）

### T2.1 P0-3 采集工作台切篇与转完成态平滑
- 测试先行（`use-ingest-preview.test.tsx`）：
  - 切篇 placeholder 保留 `selected: slug`，清空 body/headings/images/sources/links，暴露 `loadingPage: true` 直到新查询返回。
  - `streaming → completed` 且完成快照未到时 `preview` 为 undefined（不展示旧草稿）且暴露 `completing`/`loading` 态供 UI 显示骨架，不闪「预览暂不可用」。
  - 既有隔离用例继续通过。
- 实现：
  - `useIngestPreview` 返回 `loadingPage`、`loadingCompleted`（`isPlaceholderData` 或 status 过渡判断），placeholder 保留 `selected`。
  - `IngestLiveView` 在 `loadingPage` 时保留 `<IngestPaper>`（传入 `loading` 标志）或渲染骨架；`IngestPaper` 增加 `loading?: boolean`：保持 Tab 栏与标题稳定，正文/对照区显示骨架。

### T2.2 P0-4 宽屏真并排对照 + 底部按钮文案
- 测试先行：
  - `tab === 'compare'` 时宽容器（用容器类）渲染左右双栏，`SourceExcerpts` 在独立右栏；`article` ref 仍指向正文容器；窄容器退化上下（CSS）。
  - `tab === 'paper'` 底部按钮文案为 `t('studio.compare')`（非 `studio.open`）；非 paper 态显示 `labels.paper`；外链「打开原文」仍用在来源卡片。
- 实现：`globals.css` 增加 `.studio-compare` 容器查询（≥760px 两列，各自 `max-h-[65vh] overflow-y-auto`）；`IngestPaper` 结构调整；i18n 补充 `studio.comparePaperTitle` 等必要键。

## Batch 3（P1-1 + P1-2）

### T3.1 P1-1 阅读助手「批注」Tab + 高亮浮层 + 纸面减负
- 测试先行：
  - `ContextPanel` Tab 顺序 `outline/notes/related/info`，notes 正文由 `WikiReadingView` 经 `dock.notesSlot` portal 注入；只消费已有 `pageHighlights.highlights` 与 `explainCards.cards`，不发新请求。
  - 列表按 `anchor.start` 升序合并高亮与解释卡，未锚定卡片归底部分组；显示计数；「全部展开/全部收起」存在非生成中卡片时可用。
  - 点击定位：高亮优先 `[data-highlight-band="<id>"]` 否则 `[data-md-block-start]`；解释卡 `[data-explain-card-slot="<id>"]` 且折叠时先展开；调用 `onNavigate`（窄屏）；滚动 `scrollIntoView({ block: 'center' })`（reduced-motion 用 auto）；一次性 CSS class 高亮，不改正文 DOM。
  - `HighlightEditPopover` 新增「问 AI / 深入解释 / 复制」按钮；复制调用 `navigator.clipboard.writeText`；问 AI 调 `askAboutSelection`；深入解释调 `onExplain`；`explaining` 时禁用并提示。
  - 键盘：Tab/方向键/Home/End/Esc。
- 实现：`reading-dock.tsx` 增加 `notesSlot/setNotesSlot`；`context-panel.tsx` 加 `notes` Tab；新建 `wiki/reading-notes-tab.tsx`（列表 + 定位逻辑，纯函数抽到 `lib/reading-notes.ts` 便于单测）；`highlights-layer.tsx` 透传 `onExplain` / `explaining`；`highlight-edit-popover.tsx` 扩展；`WikiReadingView` 注入 notes portal 与回调；`ExplainCardControls` 条件：桌面停靠且有 `<2` 张展开卡不渲染（无停靠时保留）。

### T3.2 P1-2 信息 Tab 掌握度与可点击来源
- 测试先行：
  - 信息 Tab 复用 `['mastery', subjectId, slug]`，展示状态徽章、置信度、证据条数、到期/下次复习时间，可展开最近证据（`evidence.kind.*` 标签）；失败可局部重试不影响元信息。
  - 来源区按 `GET /api/sources?slug=` 对齐：命中真实来源的行可点击打开来源对照并选中该文档，并有链接图标跳 `/sources/<id>?s=<subjectSlug>`；未命中的 frontmatter 文本保持只读。
  - `SourcePanel` 支持 `requestedSourceId` + `nonce`，不覆盖用户后续手动切换。
- 实现：`context-panel-context-tab.tsx` 增加 mastery query/card 与来源列表；`wiki-reading-view.tsx` 维护 `requestedSource` 状态并传给 `SourcePanel`；`source-comparison.tsx` 读取受控目标并选择对应文档。

## Batch 4（P1-3 + P1-4）

### T4.1 P1-3 采集单任务顶栏 + 首页并行入口 + 弹层首读直达
- 测试先行：
  - `IngestTaskSwitcher` `tasks.length <= 1` 不渲染 tablist，仍渲染归档目标/继续添加/错误；多任务保留键盘导航。
  - `IngestLiveView` `done && start` 保留「返回探索」次级按钮触发 `onBackground`。
  - `DashboardIngestHero` running（含 disconnected）渲染「+ 新建采集」跳 `/ingest`。
  - `TaskPopover` 完成 ingest 行使用 div + 主 Link + 次级 `FirstReadLink`（无嵌套 `<a>`），`firstRead` 存在时才请求 directory。
- 实现：`ingest-task-switcher.tsx` 条件渲染并新增 `targetSlot`/compact 头部或与 `IngestLiveView` header 合并；`ingest-live-view.tsx` 返回探索按钮；`dashboard-ingest-hero.tsx` 并行按钮；`jobs-panel.tsx` 行结构调整。

### T4.2 P1-4 复习卡片化展开 + 最近更新阅读环
- 测试先行：
  - `DueForReview` 默认 3 条，>3 有展开/收起，展开显示全部（≤20），`total > entries.length` 显示余量说明；容器类名与标题规格。
  - 抽取 `ReadingRing` 到 `shared/reading-ring.tsx`，侧栏与首页最近更新共用；首页最近更新用 `useReadingList` 映射进度、`hasUpdate` 徽标；链接仍为 `withSubjectParam('/wiki/' + slug, subject.slug)` 从头打开。
- 实现：`due-for-review.tsx`、`shared/reading-ring.tsx`、`sidebar-article.tsx`、`dashboard/recent-pages.tsx`、`page.tsx`。

## Batch 5（P2-1 + P2-2 + P2-3）

### T5.1 P2-1 主题 ZIP 导入冲突对话框
- 测试先行：`import-conflict-dialog.tsx` 预填不冲突建议 slug、实时校验（非法/重名禁用）、确认携 slug 调用、错误完整展示 `role=alert` 不截断；`subjects/page.tsx` 不再调用 `window.prompt`。
- 实现：新建 `components/subjects/import-conflict-dialog.tsx`（OverlayPortal/useDialogFocus/useOverlayMotion/Input/Button），`subjects/page.tsx` 状态机与文件暂存、错误横幅可关闭。

### T5.2 P2-2 采集多文件追加与模式回跳
- 测试先行：`chooseFiles` 追加去重（name::size::lastModified）保留顺序；「清空已选」；`showAccepted` 无 remaining 时回 `auto` 并重置 input/kind；部分失败保留模式与明细。
- 实现：`ingest-workbench.tsx`（纯函数去重可抽到 `lib/ingest-files.ts` 单测）。

### T5.3 P2-3 侧栏 `.tip` · 探索行直达 · ⌘K 扩展 · 手势说明
- 测试先行：
  - 侧栏底部 4 图标使用 `data-tip` + `.tip`，无 `title`，保留 `aria-label`/`aria-keyshortcuts`；侧栏容器不裁切（CSS 调整）。
  - 探索邻居行：外 div 含聚焦 `<button>` + 直接打开 `<Link>`，无嵌套交互元素；桌面 hover/focus 显隐含，触屏可见。
  - `⌘K`：`>` 开头只显示快捷指令且不调 `/api/search`；常规搜索含 Wiki 页 + 当前主题来源（≤5，来自 `useSourceDirectory` 缓存）+ 快捷指令（≤4）；预览按类型渲染；指令目录纯函数可测。
  - `ShortcutsDialog` 含桌面双击提示（中英文）。
- 实现：`sidebar.tsx` + `globals.css`（`.tip-t` 或 `.tip-tl` 向上变体）；`explorer.tsx` 行结构；`command-palette.tsx` + `search-preview.tsx` + 新 `lib/command-items.ts`；`shortcuts-dialog.tsx`。

## 收尾
- 运行全量检查：`npm test -- --minWorkers=1 --maxWorkers=4`、`npx --no-install tsc --noEmit`、`npm run lint`、隔离 env `npm run build`、`git diff --check`。
- 隔离 SQLite/vault 生产构建浏览器验收（1440×900 与 390×844、明暗、中英）。
- 更新 `docs/specs/2026-12-22-ux-improvements.md` 第六节与模块 CLAUDE.md / CHANGELOG（按需）。
