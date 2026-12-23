# 三档体验改进规格（P0 / P1 / P2）

- **基线提交**：`d7083130`（`main`，含桌面工作台 P1–P6 与实时采集工作台）
- **开发分支**：`feat/ux-improvements`
- **隔离工作树**：`/Users/nickhopps/Documents/playground/weftwise/.claude/worktrees/weftwise/ux-improvements`
- **交互参考稿**：`/Users/nickhopps/Documents/playground/weftwise/docs/prototypes/2026-12-22-ux-improvements/index.html`（仅作交互与视觉参考，不作为产品实现或验收证据）

---

## 一、目的与项目原则核对

本次改进面向桌面工作台与最新合入的实时采集工作台，按 **P0（缺陷与高体感痛点）→ P1（核心体验跃迁）→ P2（精细抛光）** 三档收口 11 项高价值体验问题，打通三条核心使用闭环：

1. **采集 → 预览对照 → 后台追踪 → 首读直达**（消除切篇/完成态闪跳、真双栏原文对照、收紧单任务顶栏、补全后台并行采集与首读直达）。
2. **阅读 → 划线/解释/练习 → 掌握度与复习回看**（修复练习变体公式渲染与到期复习路由、在阅读助手内建立可跳转批注清单与本页掌握度/可点击来源）。
3. **探索与全局桌面操作流**（首页视觉与阅读环统一、替换原生 `window.prompt`、多文件追加、统一 tooltip 与 `⌘K` 扩展）。

### 项目原则核对

- **内容质量优先**：修复变体练习的 LaTeX/Markdown 渲染与采集对照可读性，让公式、原文核对与复习回看直接可用；不引入任何虚构数据或推断结论。
- **完全 AI-Native**：全部 11 项均不增加自动模型调用，不改变现有自动成文、审批与发布边界；掌握度回显复用已有 `page_evidence` 读时派生，不新增模型推理。
- **护栏和校验保持轻量**：不新增重型校验规则或新数据库表；所有改动沿用现有 API、Saga 边界、主题隔离与前端状态约定。

---

## 二、全局约束与不变量

1. **零新增数据库迁移与零新增 LLM 调用**：所有服务端数据均复用既有接口（`/api/mastery`、`/api/sources`、`/api/jobs/[id]/preview`、`/api/highlights`、`/api/explain-cards`、`/api/subjects/import` 等）；除非某项明确需要极小只读字段补充，原则上不破坏现有 API 契约。
2. **保留既有安全与隔离边界**：
   - 严格维持实时采集工作台既有不变量（`docs/specs/2026-12-20-ingest-studio.md`）：切篇占位不得泄露上一篇的正文、图片、大纲或原文摘录；旧轮次 `attempt`、URL 重抓与跨主题隔离不放松。
   - 严格维持阅读导航与正文坐标不变量（`docs/specs/2026-12-16-desktop-workspace.md`）：不得因批注跳转、高亮浮层或练习回显破坏正文 `selectionBlocks` 文本坐标；「最近更新」点击保持普通链接从头阅读语义，不破坏既有续读优先级。
   - 严格维持 `renderMarkdown` 能力隔离：`<QuizBlock>` 不得直接依赖 `QueryClientProvider`，也不得在编辑器预览等非阅读语境下泄露判分/掌握度交互。
3. **多语言、明暗主题与无障碍**：
   - 所有新增或修改的文案同步维护 `src/lib/i18n/messages/zh-CN.ts` 与 `src/lib/i18n/messages/en.ts`。
   - 兼容浅色与暖调墨色暗色主题（遵循现有对比度测试 `theme-token-contract.test.ts`）、`prefers-reduced-motion`、键盘导航（含 IME 输入法保护）及 390px 窄屏至 1440px+ 桌面视口，无横向溢出。

---

## 三、详细需求规格

### P0 · 缺陷修复与采集工作台核心体验（4 项）

#### P0-1：修复首页「该复习了」嵌套 slug 编码与缺失 `?s=` 参数

- **现状缺陷**：`src/components/dashboard/due-for-review.tsx` 第 68 行使用 ``/wiki/${encodeURIComponent(entry.slug)}``，导致嵌套路径（如 `linear-algebra/eigenvalues`）中的 `/` 被编码为 `%2F` 命中 404，且未携带 `?s=<subjectSlug>`，新标签打开或切主题边缘可能落错主题。
- **目标行为**：
  - 复用或抽取分段编码的 Wiki 链接构造（`slug.split('/').map(encodeURIComponent).join('/')`），并结合 `withSubjectParam(..., subjectSlug)` 拼接主题参数（与 `reading-footer.tsx` 保持一致）。
  - `DueForReview` 显式接收或从 `useCurrentSubject()` 获取当前 `subjectSlug`；在 `subjectSlug` 可用时始终输出 `/wiki/<encoded-segments>?s=<subjectSlug>`。
  - 保持 `/api/mastery?due=1` 按 `subjectId` 缓存隔离。
- **涉及文件**：`src/components/dashboard/due-for-review.tsx`、`src/app/(app)/page.tsx`（如需透传 `subjectSlug`）、对应测试。

#### P0-2：「换个例子练习」支持 Markdown / 公式渲染，并回显本页历史自评与掌握度

- **现状缺陷**：
  1. `src/components/wiki/quiz-block.tsx` 的 `Practice` 组件对变体题干与答案使用 `whitespace-pre-wrap` 纯文本渲染，含 LaTeX 公式（`$...$` / `$$...$$` / `\(...\)`）或行内代码时直接暴露源码。
  2. `Grade` 的自评状态只存于组件本地 state，刷新页面或下次复习回来无法看到该题上次的自评结果。
- **目标行为**：
  - **富文本与公式渲染（严防循环依赖）**：`src/lib/markdown-client.ts` 已静态 import `QuizBlock`，不得在 `quiz-block.tsx` 中形成不安全的循环依赖。通过在 `QuizInteractiveContext`（或 `QuizBlockProps`）注入由 `markdown-client.ts` 提供的只读富文本渲染回调（调用 `renderMarkdown(text, undefined, { math: true })`，刻意关闭 `interactive` / `selectionBlocks` / `headingAnchors`，自动走 `normalizeMathDelimiters` 兼容 `\(...\)` / `\[...\]`），将变体题干与答案渲染为规范 Markdown + KaTeX 公式与代码样式。
  - **历史自评回显（不让 `QuizBlock` 依赖 React Query）**：
    - 仅在阅读页（`WikiReadingView`）按需拉取 `GET /api/mastery?slug=<slug>`（与 P1-2 共用同一 React Query 缓存键 `['mastery', subjectId, slug]`，零重复请求），将最近一次按 `anchor` / `questionFingerprint` 匹配的测验自评结果通过 `interactive` 透传给 `QuizBlock`。
    - 当某道原题存在历史自评记录时，在练习块中以轻量、不抢戏的只读标签展示「上次自评：答对 / 需复习 · 日期」（不影响本次继续展开答案、重新自评或点击「换个例子练习」）。
    - 本次自评保存成功后，通过 `onRecorded` 回调使 `['mastery', subjectId, slug]` 与 `['mastery-due', subjectId]` 失效，让阅读助手与首页复习清单即时同步。
- **涉及文件**：`src/lib/markdown-client.ts`、`src/components/wiki/quiz-block.tsx`、`src/components/wiki/page-renderer.tsx`、`src/components/wiki/wiki-reading-view.tsx`、`src/lib/i18n/messages/{zh-CN,en}.ts`。

#### P0-3：消除采集工作台切篇与转完成态时的纸面卸载闪跳

- **现状缺陷**：
  1. `src/hooks/use-ingest-preview.ts` 在切篇 `placeholderData` 中将 `selected` 设为 `null`，导致 `IngestLiveView` 卸载 `<IngestPaper>`，短暂闪出「正在整理原文 / 预览暂不可用」占位卡片后再重新挂载。
  2. `use-ingest-preview.ts` 在 `status` 刚从 `streaming` 切到 `completed`、完成态快照尚未返回时，因 `(status === 'completed') === (data?.status === 'completed')` 返回 `undefined`，导致整块工作台短暂塌缩成纯链接或空态。
- **目标行为**：
  - **切篇平滑过渡**：当用户切换到 `prior.pages` 中已存在的目标 `slug` 时，`placeholderData` 保持 `selected: slug`，同时仍然严格清空 `body: ''`、`headings: []`、`images: []`、`sources: []`、`links: []`（绝不把旧篇内容、图片或原文摘录泄露给新篇），并向 UI 暴露加载态标志（如 `loadingPage: boolean`）。
  - **转完成态平滑过渡**：任务刚进入 `completed` 且同 `jobId` / `subjectId` / `reconnect` 的完成态预览正在首次拉取时，保留工作台布局外壳与加载骨架，不闪现旧草稿作为已发布成稿，也不闪回「预览暂不可用」；快照到达后直接展示最终 `published` 目录与成稿（若预览请求真失败，再按既有逻辑降级到 `ingest-articles`）。
  - `<IngestPaper>` 在 `loading` 态保持 Tab 栏与目标文章标题/阶段徽标稳定挂载，正文区/对照区渲染轻量骨架，加载完成后自然替换；同时保持 `docs/specs/2026-12-20-ingest-studio.md` 全部隔离规则（跨 attempt、URL 重抓、空目录、慢请求乱序）。
- **涉及文件**：`src/hooks/use-ingest-preview.ts`、`src/app/(app)/_components/ingest-live-view.tsx`、`src/app/(app)/_components/ingest-paper.tsx`。

#### P0-4：采集「原文对照」改为宽屏真并排 + 修正底部按钮撞名

- **现状缺陷**：
  1. `src/app/(app)/_components/ingest-paper.tsx` 在 `tab === 'compare'` 时把 `<SourceExcerpts>` 渲染在正文上方，形成上下串排，长草稿无法边看边核对原文。
  2. 纸面底部切换按钮在 `paper` 态使用 `studio.open`（「打开原文」），与 `SourceExcerpts` 内跳转原文的链接文案完全同名。
- **目标行为**：
  - 为 `IngestPaper` 内容区建立响应式对照容器（基于容器查询，阈值与 `studio-grid` 保持一致，如 ≥ 760px）：在 `tab === 'compare'` 时，宽容器渲染左右双栏（左栏草稿/成稿正文、右栏 `<SourceExcerpts>`），两栏各自受控高度（如 `max-h-[65vh]`）并独立纵向滚动，带清晰小标题区分；窄容器（< 760px）自然退回上下排列且不溢出。
  - 保持 `article` ref 指向正文容器，确保 `outline` Tab 切回时渲染标题提取与跳转滚动不受影响。
  - 底部切换按钮在 `tab === 'paper'` 时文案改为 `t('studio.compare')`（中文「原文对照」/ 英文 `"Compare sources"`，或专用清晰键），点击切到 `compare`；在非 `paper` 态显示 `t(labels.paper)` 切回预览；原文卡片外链继续保留 `studio.open`（「打开原文」）。
- **涉及文件**：`src/app/(app)/_components/ingest-paper.tsx`、`src/app/globals.css`、`src/lib/i18n/messages/{zh-CN,en}.ts`。

---

### P1 · 核心体验跃迁（4 项）

#### P1-1：阅读助手新增本页「批注」可跳转清单 + 高亮浮层追问/解释 + 纸面减负

- **现状痛点**：阅读助手「信息」Tab 仅展示高亮与批注两个不可点击的数字；点击已有高亮只能换色/删除，想追问 AI 或生成解释需重新划词；纸面顶部批注折叠条与更新条、先修条叠加显得拥挤。
- **目标行为**：
  - **阅读助手「批注」Tab**：
    - 在 `ContextPanel`（桌面停靠与窄屏抽屉共用）新增 `notes` Tab（Tab 顺序：`outline` / `notes` / `related` / `info`，样式紧凑不换行不溢出；有条目时显示计数徽标或括号计数），通过 `ReadingDock` 的新 slot（如 `notesSlot`）由 `WikiReadingView` 门户挂载，直接消费已有的 `pageHighlights.highlights` 与 `explainCards.cards`，不新增 API 请求。
    - 列表按正文位置（`anchor.start` 升序）合并或清晰分组展示本页高亮与深入解释卡（未锚定解释卡归至底部「未定位批注」分组）：高亮项展示色点、引文摘录、章节名；解释卡项展示图标、引文、生成/失败/收起状态。
    - 顶部集成「全部展开 / 全部收起」控制（当本页存在非生成中解释卡时可用）。
    - **点击定位**：窄屏抽屉下先调用 `dock.slots?.onNavigate?.()` 关闭抽屉；高亮项优先定位 `[data-highlight-band="<id>"]`（若多行取首条色带，找不到则退回对应 `[data-md-block-start]` 块）；解释卡项定位 `[data-explain-card-slot="<id>"]`（若卡片当前折叠，自动触发展开再滚动）。滚动至可视区中部（尊重 `prefers-reduced-motion`），并施加一次性轻量动画高亮（仅 CSS class/outline，严禁修改正文文本 DOM 节点以保护选区坐标）。
  - **高亮编辑浮层增强（`HighlightEditPopover`）**：
    - 保留四色色盘与删除按钮，新增三个快捷动作：**问 AI**（携带该高亮的 `quote`、`section` 与有效块选区打开 Ask AI，遵循既有版本/块锚点规则）、**深入解释**（调用 `onExplain` 触发解释卡；若本页正在生成解释卡则禁用并给提示）、**复制**（复制 `highlight.anchor.quote` 到剪贴板并反馈）。
    - 完善键盘交互（Tab / 方向键 / Home / End / Esc）与窄屏边界翻转（复用 `useReaderPopover`）。
  - **纸面首屏减负**：在桌面助手可承接批量折叠后，仅当本页存在 ≥2 张展开态解释卡或处于无停靠助手语境时在纸面保留轻量内联控制，避免单张卡片或全收起时白占一行。
- **涉及文件**：`src/components/layout/reading-dock.tsx`、`src/components/layout/context-panel.tsx`、`src/components/wiki/wiki-reading-view.tsx`、`src/components/wiki/highlights-layer.tsx`、`src/components/wiki/highlight-edit-popover.tsx`、`src/components/wiki/explain-card.tsx`、`src/app/globals.css`、`src/lib/i18n/messages/{zh-CN,en}.ts`。

#### P1-2：阅读助手「信息」Tab 接入本页掌握度回显与可点击来源

- **现状痛点**：掌握度仅藏在全屏图谱图层中，阅读当下不可见；「信息」Tab 的 `fm.sources` 为静态纯文本，无法直达来源对照或来源详情。
- **目标行为**：
  - **本页掌握度卡片**：
    - 对非 meta 页复用 `GET /api/mastery?slug=<slug>`（与 P0-2 共用 React Query key `['mastery', subjectId, slug]`，不重复发请求），在「信息」Tab 展示：掌握状态徽章（未学习 / 已接触 / 已掌握 / 卡壳）、置信度、证据条数、到期或下次复习时间（存在 `dueAt` 时显示「今天到期 / 逾期 N 天 / YYYY-MM-DD 复习」），支持折叠展开查看最近证据列表（复用 `evidence.kind.*` 人类可读标签）；加载失败可局部重试，不影响其他元信息。
  - **可点击来源列表**：
    - 将「信息」Tab 中的来源区与页面真实关联来源（`GET /api/sources?slug=<slug>` 或从 `WikiReadingView` 传入的轻量来源元数据）对齐：
      - 命中真实来源记录的条目：点击直接打开来源对照并选中该份文档（为 `SourcePanel` 增加可选的受控/触发式目标 `requestedSourceId` 与序号/nonce，保证每次点击都能准确切到对应文档，同时不覆盖用户后续手动切换下拉框）；右侧附轻量链接图标可跳转 `/sources/<id>?s=<subjectSlug>`。
      - 仅存在于 frontmatter 且未命中当前来源记录的旧文本项：保持只读文本降级展示，不报错、不造假链接。
- **涉及文件**：`src/components/layout/context-panel-context-tab.tsx`、`src/components/wiki/wiki-reading-view.tsx`、`src/components/wiki/source-comparison.tsx`、`src/lib/i18n/messages/{zh-CN,en}.ts`。

#### P1-3：采集工作台收紧单任务顶栏 + 首页运行期保留新增入口 + 弹层首读直达

- **现状痛点**：单任务也常驻多任务切换条 + 独立「归档到」行 + header，三层堆叠压缩预览区，完成态且有首读时隐藏了返回按钮；首页运行采集时新建按钮被完全替换；关闭底部提醒后，顶栏 `TaskPopover` 看不到首读直达。
- **目标行为**：
  - **单任务顶栏收紧**：`IngestTaskSwitcher` 仅当 `tasks.length > 1` 时渲染顶部多任务 Tab 栏；单任务时省略该栏，将「归档到」主题徽标、`＋继续添加 / 继续采集` 动作按钮（以及入队级错误提示）收口到工作台顶部紧凑区域（或 `IngestLiveView` header），释放垂直高度。多任务时仍完整保留键盘切换（`ArrowLeft`/`ArrowRight`/`Home`/`End`）。
  - **完成态返回出口**：当 `done && start` 时，`IngestLiveView` header 保留轻量次级按钮「返回探索」（点击触发 `onBackground`），不再强制用户找浏览器后退。
  - **首页运行期并行入口**：`DashboardIngestHero` 在 `running` 态（包括断线提示态与运行进度条态）旁保留紧凑的「+ 新建采集」按钮，点击跳转 `/ingest`，允许用户在长任务运行期间发起新的并行采集。
  - **顶栏弹层首读直达**：在 `JobsPanel` 的 `TaskPopover` 中，对 `item.type === 'ingest' && item.status === 'completed' && item.subjectId && item.subjectSlug` 的行，复用 `FirstReadLink`（仅当 `firstRead(subjectId, item.id)` 存在时才发起单次 `directory=1` 校验），校验有效时在行右侧展示次级「开始阅读」直达链接（结构上将行容器改为 `div` 内含主 `<Link>` + 次级 `<FirstReadLink>`，避免嵌套 `<a>` 违规 DOM，并保持键盘方向键导航可用）。
- **涉及文件**：`src/app/(app)/_components/ingest-task-switcher.tsx`、`src/app/(app)/_components/ingest-workbench.tsx`、`src/app/(app)/_components/ingest-live-view.tsx`、`src/app/(app)/_components/dashboard-ingest-hero.tsx`、`src/components/shared/jobs-panel.tsx`、`src/lib/i18n/messages/{zh-CN,en}.ts`。

#### P1-4：首页「该复习了」卡片化与展开全部 +「最近更新」阅读进度环

- **现状痛点**：`DueForReview` 停留在旧版裸列表风格且超限条目无法展开；首页「最近更新」未利用已查好的 `items` 展示阅读状态。
- **目标行为**：
  - **「该复习了」卡片化与展开**：
    - 视觉容器升级为与「最近更新」一致的 `rounded-xl border border-border bg-surface divide-y divide-border-subtle`，标题统一采用 `text-base font-semibold`（附到期总数徽标与轻量副标题）。
    - 默认展示前 3 条（`entries.length <= 3` 时不显示展开控件）；当 `entries.length > 3` 时提供「展开全部 (N) / 收起」切换按钮，展开后展示接口返回的全部到期条目（上限 20 条）；若 `total > entries.length`，在展开态底部展示「还有 M 篇未列出」的真实余量说明。
  - **「最近更新」阅读环**：
    - 将 `SidebarArticle` 中的 `ReadingRing` 抽离为共享纯展示组件（如 `src/components/shared/reading-ring.tsx`），供侧栏与首页「最近更新」共同使用。
    - 首页「最近更新」将已查好的 `items` 按 slug 映射（并在客户端复用 `useReadingList` 保持跨 tab/返回实时同步），左侧以 `ReadingRing` 替代固定文档图标，显示未读 / 阅读中进度 / 已读状态，并在 `hasUpdate` 时展示轻量「有更新」徽标。
    - 点击「最近更新」仍保持 `withSubjectParam('/wiki/' + page.slug, subject.slug)` 从头打开语义，不破坏 P3/P4 续读优先级契约。
- **涉及文件**：`src/components/shared/reading-ring.tsx`、`src/components/layout/sidebar-article.tsx`、`src/components/dashboard/due-for-review.tsx`、`src/components/dashboard/recent-pages.tsx`（新增轻量组件）、`src/app/(app)/page.tsx`、`src/lib/i18n/messages/{zh-CN,en}.ts`。

---

### P2 · 精细抛光（3 项）

#### P2-1：主题 ZIP 导入冲突替换原生 `window.prompt()`，完整呈现导入错误

- **现状痛点**：`src/app/(app)/subjects/page.tsx` 遇到 `409 slug-conflict` 弹出阻塞式原生 `window.prompt()`，无建议 slug、无即时校验；报错被 `max-w-60 truncate` 截断。
- **目标行为**：
  - 新增统一工作台风格的导入冲突对话框（复用 `OverlayPortal`、`useDialogFocus`、`useOverlayMotion`、`Input`、`Button`），替换 `window.prompt()`。
  - 收到 `ImportSubjectError(code === 'slug-conflict')` 时打开弹窗，暂存当前 `File` 对象，自动根据文件名/冲突 slug 推导并预填不与现有 `subjects` 列表冲突的建议 slug（如 `foo-2`、`foo-3`；无法从文件名得到合法 ASCII slug 时留空）。
  - 输入框使用 `sanitizeSubjectSlugInput`，提交前与输入期实时校验 `SUBJECT_SLUG_RE`、`MAX_SUBJECT_SLUG_LENGTH` 及是否与当前列表重名；校验不通过禁用确认按钮并显示清晰原因。
  - 点击确认携新 slug 调用 `importSubject(file, normalizedSlug)`；若导入失败（含再次冲突或其他 400/413/500 错误），在弹窗内或页面顶部独立可换行 `role="alert"` 横幅中完整展示错误并支持关闭，不再截断。
- **涉及文件**：`src/app/(app)/subjects/page.tsx`、`src/components/subjects/import-conflict-dialog.tsx`（新增）、`src/lib/i18n/messages/{zh-CN,en}.ts`。

#### P2-2：采集多文件追加选入与提交后模式回跳修正

- **现状痛点**：
  1. `ingest-workbench.tsx` 的 `chooseFiles` 覆盖已有 `selectedFiles`，无法跨目录分批选文件。
  2. 非 `auto` 模式提交成功后，`showAccepted` 将 `mode` 硬编码切回 `'file'`，与默认主入口 `'auto'` 割裂。
- **目标行为**：
  - `chooseFiles(incoming)` 改为在现有 `selectedFiles` 后追加新文件，按 `${file.name}::${file.size}::${file.lastModified}` 去重保留先选顺序；文件列表区域提供「清空已选」按钮，方便一次性重置。
  - 拖拽或粘贴文件时同样走追加去重逻辑并切到 `'file'` 模式展示已选清单。
  - `showAccepted` 在 `!remaining` 时统一回到默认入口 `setMode('auto')`（同时重置 `input`、`kind`），不再硬编码切回 `'file'`；有部分失败（`remaining` 非空）时保留当前模式与失败明细。
- **涉及文件**：`src/app/(app)/_components/ingest-workbench.tsx`、`src/lib/i18n/messages/{zh-CN,en}.ts`。

#### P2-3：侧栏统一 `.tip` · 探索行直达 · `⌘K` 来源与快捷指令 · 双击手势说明

- **现状痛点**：侧栏底部 4 图标用原生 `title` 与顶栏 `.tip` 不一致；探索页关联列表点击只能聚焦节点、无法一步直达阅读；`⌘K` 仅覆盖页面，键盘流无法搜来源或触发高频工作台动作；桌面双击唤起 Ask AI 未在快捷键说明中列出。
- **目标行为**：
  - **侧栏底部统一 `.tip`**：`sidebar.tsx` 桌面端底部健康检查、版本历史、快捷键、设置四个纯图标按钮统一改用 `.tip` 向上气泡（移除原生 `title` 避免双气泡，保留 `aria-label` 与 `aria-keyshortcuts`；确保侧栏父容器不裁切顶部提示气泡，靠近左缘按钮采用左对齐向上变体 `.tip-tl` 如需，窄屏按既有 `@media (max-width: 639px)` 自动隐藏）。
  - **探索页关联行直达阅读**：`explorer.tsx` 的 `neighbors` 列表中，将每行改为非嵌套的兄弟结构（`<div className="flex ...">` 内含「聚焦节点 `<button>`」+「直接打开阅读 `<Link>`」），避免 `<button>` 嵌套 `<a>`；桌面端悬停/聚焦时显式高亮直达图标，触屏/窄屏始终可见，不破坏既有键盘焦点回归语义。
  - **`⌘K` 扩展来源检索与 `>` 快捷指令**：
    - 保持 Wiki 页面检索、最近阅读、排序、双栏预览、新标签定位和「无结果转问 AI」全部既有语义不变。
    - 引入轻量命令目录（新建采集 `/ingest`、管理主题 `/subjects`、健康检查 `/health`、版本历史 `/history`、任务中心 `/tasks`、打开设置、快捷键速查、切换明暗主题；支持中英文标题与关键词匹配）。
    - 当输入以 `>` 开头时，直接过滤并展示快捷指令（不触发 `/api/search` 网络请求，不显示无意义的搜索报错）；常规非空搜索时，第一分组仍为 Wiki 页面，其下按需追加低噪音的「当前主题来源」分组（客户端过滤已缓存的 `useSourceDirectory`，上限如 5 条，点击跳转 `/sources/<id>?s=<subjectSlug>`）与「快捷指令」分组（上限如 4 条）。
    - 桌面右侧预览区根据当前选中项类型渲染：页面项沿用 `SearchPreview`；来源项展示来源标题、格式、描述与打开按钮；指令项展示指令说明与快捷键徽标（不向 `/api/pages/...` 发错误请求）。
  - **手势说明补齐**：在 `ShortcutsDialog` 底部提示中补充「在桌面端空白区域双击可快速唤起问 AI」（中英文同步）。
- **涉及文件**：`src/components/layout/sidebar.tsx`、`src/app/globals.css`、`src/components/dashboard/explorer.tsx`、`src/components/search/command-palette.tsx`、`src/components/search/search-preview.tsx`、`src/components/layout/shortcuts-dialog.tsx`、`src/lib/i18n/messages/{zh-CN,en}.ts`。

---

## 四、建议实施顺序与任务拆分

按「每步可独立测试、最小逻辑提交」推进：

1. **Batch 1（P0-1 + P0-2）**：修复 `DueForReview` 路由缺陷 + `QuizBlock` 变体公式渲染与历史自评回显。
2. **Batch 2（P0-3 + P0-4）**：修复 `useIngestPreview` 切篇/完成态闪跳 + `IngestPaper` 宽屏真双栏对照与底部按钮文案。
3. **Batch 3（P1-1 + P1-2）**：阅读助手「批注」可跳转清单、高亮浮层增强、纸面减负 + 「信息」Tab 掌握度与可点击来源。
4. **Batch 4（P1-3 + P1-4）**：采集单任务顶栏收紧、首页运行期并行入口、弹层首读直达 + 首页「该复习了」卡片化展开与「最近更新」阅读环。
5. **Batch 5（P2-1 + P2-2 + P2-3）**：主题导入冲突弹窗、采集多文件追加与模式回跳、侧栏 `.tip` / 探索行直达 / `⌘K` 扩展与手势说明。
6. **收尾文档与联合验收**：补充本 spec 的实现与验证记录，按需更新 `CHANGELOG.md`（若适用）。

---

## 五、验收标准

1. **TDD 先行**：所有行为变更与缺陷修复均先编写失败测试复现，再实现并通过。纯样式、文案、文档改动按项目例外说明原因并给出真实浏览器目视/实测证据。
2. **自动检查（退出码全为 0）**：
   - 全量 `npm test`（建议 `--minWorkers=1 --maxWorkers=4` 避免并发资源抖动）
   - `npx --no-install tsc --noEmit`
   - `npm run lint`（不引入新增警告或错误）
   - 隔离环境变量下的 `npm run build`（独立临时 `VAULT_PATH` 与 `DATABASE_PATH`）
   - `git diff --check`
3. **隔离浏览器实测**：使用临时 SQLite 与 vault 启动生产构建，在桌面宽屏（如 1440×900）与手机窄屏（390×844）、浅色与暗色、中英文下实测：
   - `P0-1` 嵌套 slug 与 `?s=` 跳转命中真实页面；
   - `P0-2` 变体练习 KaTeX 公式渲染与自评刷新后回显；
   - `P0-3` / `P0-4` 采集工作台切篇无卸载闪跳、宽屏并排对照独立滚动与窄屏回退；
   - `P1-1` / `P1-2` 批注清单点击滚动定位、高亮浮层追问/解释/复制、信息页掌握度与点击来源直达对照；
   - `P1-3` / `P1-4` 单/多任务顶栏切换、首页运行态并行入口、任务弹层首读直达、复习卡片展开与最近更新阅读环；
   - `P2-1` / `P2-2` / `P2-3` ZIP 冲突命名弹窗、多文件追加与回跳、侧栏 `.tip` 无裁切、探索行直达、`⌘K` 来源与 `>` 指令。
4. **评审与合入边界**：所有工作留在 `feat/ux-improvements` 分支及对应 worktree；**合并、推送、建 PR、删除 worktree 或分支前必须向 Nick 确认授权**，并在合并前询问是否需要独立评审。

---

## 六、实现与验证记录

### 6.1 提交清单

| 提交 | 对应条目 | 说明 |
|------|----------|------|
| `dbaf5720` | P0-1 | 复习链接保留主题参数并正确编码嵌套 slug |
| `7ce7348f` | P0-2 | 换题支持 Markdown 公式渲染并回显历史自评 |
| `a0bfc4c2` | P0-2 | 掌握度 hook 的主题 ID 接受空值 |
| `0535fa29` | P0-3 / P0-4 | 切篇与完成态平滑过渡并升级原文对照 |
| `6c963d08` | P1-1 | 新增批注页签、清单定位与高亮快捷动作 |
| `1164c978` | P1-2 | 信息页展示掌握度回显与可点击来源 |
| `bf7cbc94` | P1-3 | 单任务顶栏收紧并保留并行采集与首读直达 |
| `9b5d124c` | P1-4 | 复习卡片化展开并复用阅读进度环 |
| `b84edb8b` | P2-1 | 导入冲突改用对话框并完整展示错误 |
| `c359cbe9` | P2-2 | 多文件分批追加去重并在提交后回到自动入口 |
| `1593bcb5` | P2-3 | 统一侧栏气泡、探索行直达并扩展命令面板 |
| `be2557e0` | P0-2 补充 | 带答案折叠的原题在揭晓前回显历史自评 |
| `dc46d4bc` | P0-4 补充 | 原文对照容器查询改挂在纸面外框，修正 1440 宽屏不触发并排的问题 |
| `ac453667` | 评审修复 | 单页掌握度读取自评指纹、隔离原题与变体回显，并处理评审 Minor |

### 6.2 实现摘要

- **P0-1**：`DueForReview` 使用 `withSubjectParam` 与分段编码生成 `/wiki/<nested/slug>?s=<subjectSlug>`，`page.tsx` 透传当前主题 slug。
- **P0-2**：`renderMarkdown` 为交互块注入 `renderRichText`（仅 `math: true`，不传 `interactive` / `selectionBlocks` / headingAnchors）；变体题使用富文本渲染，原题与变体在揭晓前通过 `previousGrade` 回显最近一次自评（含带答案折叠的原题，`be2557e0` 补齐）；`usePageMastery` 复用 `['mastery', subjectId, slug]` 并在自评成功后失效 `['mastery', subjectId, slug]` 与 `['mastery-due', subjectId]`；`QuizBlock` 仍不依赖 `QueryClientProvider`。
- **P0-3**：`useIngestPreview` 在切篇时保留 `selected` 并清空正文/大纲/配图/来源/关联，暴露 `loadingPage` / `loadingCompleted`；`IngestPaper` 在加载态保持页签栏与标题挂载、内容区显示骨架，避免回落到占位卡或残留上一篇正文。
- **P0-4**：`IngestPaper` 的 `article` 外框挂 `container-type: inline-size`；`.ingest-compare` 在 ≥760px 容器下左右双栏并给 `.ingest-compare-scroll` 限高 `65vh` 独立滚动，窄容器上下堆叠；底部按钮在 `paper` 态使用 `studio.compare`，外链仍用 `studio.open`。浏览器验收发现 1440 宽屏下内容区被内边距压到 742px 不触发并排，`dc46d4bc` 将容器查询改挂纸面外框后修正。
- **P1-1**：`ContextPanel` 新增 `notes` 页签，由 `WikiReadingView` 通过 portal 注入 `page-notes-list.tsx`；`lib/reading-notes.ts` 合并高亮与解释卡、按锚点排序、未锚定归底并负责定位；点击仅滚动/展开/一次性高亮，不改正文 DOM；`HighlightEditPopover` 增加问 AI、深入解释与复制，支持 Tab/方向键/Home/End/Esc；桌面停靠且展开卡不足 2 张时隐藏批量折叠控件。
- **P1-2**：信息页签复用 `['mastery', subjectId, slug]` 展示掌握度、置信度、证据数与最近证据；来源列表按 `GET /api/sources?slug=` 对齐，命中真实来源的行可点击打开来源对照并通过 `requestedSourceId` + nonce 选中该文档，旁附 `/sources/<id>?s=<subjectSlug>` 外链；未关联来源保持只读。
- **P1-3**：`IngestTaskSwitcher` 仅在 `tasks.length > 1` 时渲染多任务 Tab 栏并保留方向键/Home/End；单任务收紧为紧凑一行（归档主题 + 继续添加/继续采集 + 错误提示）；完成态且有首读时 `IngestLiveView` 保留「返回探索」次级按钮；`DashboardIngestHero` 运行态旁保留「+ 新建采集」；`JobsPanel` 完成 ingest 行改为 `div` 包裹主链接与 `FirstReadLink`（仅在 sessionStorage 有首读记录时校验目录，避免嵌套 `<a>`）。
- **P1-4**：`DueForReview` 卡片化并支持默认 3 条、展开全部与收起；新增 `shared/reading-ring.tsx` 供侧栏与首页最近更新共用，首页最近更新接入阅读进度与更新徽标，链接仍从头打开。
- **P2-1**：新增 `subjects/import-conflict-dialog.tsx`（`OverlayPortal` + `useDialogFocus` + `useOverlayMotion`），按文件名与现有主题推导不冲突建议 slug，输入期用 `sanitizeSubjectSlugInput` 与 `validateImportSlug` 实时校验，确认携带新 slug 重试；错误横幅完整换行展示并可关闭；`subjects/page.tsx` 不再调用 `window.prompt()`。
- **P2-2**：`chooseFiles` 追加并按 `${name}::${size}::${lastModified}` 去重（`lib/ingest-files.ts`），文件列表提供「清空已选」；`showAccepted` 无剩余失败时回到 `auto` 并清空输入与类型，部分失败保留当前模式与明细。
- **P2-3**：侧栏底部图标统一 `data-tip` + `.tip` 向上气泡（无原生 `title`，保留 `aria-label` / `aria-keyshortcuts`）；探索邻居行改为聚焦按钮 + 直达链接的兄弟结构；`lib/command-items.ts` 定义快捷指令目录，`command-palette.tsx` 支持 `>` 指令、当前主题来源分组（≤5）与指令分组（≤4），右侧预览按类型渲染；快捷键弹窗补充桌面双击唤起问 AI 说明。
- **不变量**：未新增 DB 迁移或 LLM 调用；未改动 `selectionBlocks` 坐标；编辑器预览仍不传 `interactive`。

### 6.3 自动检查

| 命令 | 结果 |
|------|------|
| `npm test -- --minWorkers=1 --maxWorkers=4` | 通过：513 个测试文件、5105 个测试全部通过（含新增回归测试与评审修复用例） |
| `npx --no-install tsc --noEmit` | 通过（退出码 0） |
| `npm run lint` | 通过（退出码 0；22 条既有未使用变量警告，分布在 `src/hooks/use-profile.ts`、`src/server/db/repos/research-provenance-repo.ts` 及既有测试文件中，无新增警告或错误） |
| 隔离环境变量 `npm run build`（临时 `VAULT_PATH` / `DATABASE_PATH`） | 通过（退出码 0） |
| `git diff --check` | 通过（无输出） |

### 6.4 隔离浏览器验收

使用独立临时目录（vault + SQLite 副本，不改主仓数据）启动生产构建，服务监听 `http://localhost:3211`；使用播种数据覆盖嵌套页、掌握度证据、高亮、解释卡、运行中/已完成 ingest 任务与来源。桌面 1440×900、手机 390×844（CDP 设备模拟）、浅色与暗色、中文与英文均已实测。

| 条目 | 实测结果 |
|------|----------|
| P0-1 | `/wiki/advanced/nested-mastery-check?s=world-history` 正常命中真实页面，标题「嵌套路径复习验收页」，未落到「位于另一个主题」提示。 |
| P0-2 | 浅色中文：`lead-guitar-articulation` 原题揭晓前显示两条历史自评（答对 / 需复习），无判分按钮；揭晓并点「我答错了」后结果提示出现，证据数 3→4，信息页签刷新为「卡壳 · 高置信度」。暗色英文：历史自评显示 `Last self-grade: Correct / Needs review`，揭晓按钮 `Show answer`。带答案折叠原题的揭晓前回显由 `quiz-history.test.tsx` 覆盖。变体题 KaTeX 真实渲染因隔离环境未配置 LLM，无法在浏览器触发，由 `renderMarkdown` 单测覆盖。 |
| P0-3 | 切篇期间 SSE 稳定后预览请求数保持 2 次（2.2 秒观察不增长）；点击另一篇时仅出现 `[data-ingest-skeleton]`，外壳页签栏与标题保持，未出现「预览暂不可用」占位卡，正文正确切换为乙篇且不残留甲篇内容，再切回甲篇正常。 |
| P0-4 | 1440×900：`article` 宽 808px，对照双栏左右并排（body x=645 / sources x=1024，各 363px），`.ingest-compare-scroll` `max-height: 585px`（65vh）、`overflow-y: auto`；正文栏 `scrollTop=300` 时窗口与主滚动区仍为 0，独立滚动成立；底部按钮显示「草稿预览」，原文外链仍为「打开原文」。390×844：两栏上下堆叠（y=629 / y=2446，宽 332px），`max-height: none`，无横向溢出；暗色英文下标题为 `Draft body` / `Source excerpts`，底部为 `Draft preview`。 |
| P1-1 | 浅色中文桌面：批注页签列出高亮与解释卡、计数正确，点击可滚动定位并展开折叠卡片，「展开全部/收起全部」可用，高亮浮层 8 个动作（四色、问 AI、深入解释、复制、删除）可用，问 AI 引用 chip 正常。暗色英文 390×844：高亮浮层宽 245px、右缘 382px 位于 390 视口内，按钮标签为英文；Tab 聚焦首按钮，End/Home 移至末/首按钮，Esc 收起。 |
| P1-2 | 浅色中文桌面：信息页签展示掌握度与证据，点击来源打开来源对照并选中对应文档，外链可跳转 `/sources/<id>?s=<subjectSlug>`。暗色英文：信息页签显示 `MASTERY / Not studied / Evidence: 0`；点击 `note-1784459017051.md` 后来源对照下拉选中该文档；外链 `Open source page` 指向 `/sources/314d...?s=social-related`；「课堂旧笔记（未关联来源）」保持纯文本。 |
| P1-3 | 单任务顶栏为紧凑一行（归档主题 + 继续添加/继续采集 + 错误位），无 `role=tablist`；从最近采集进入多任务后出现 `role=tablist`（6 个任务），方向键/Home/End 切换选中项与焦点，地址栏 `task` 同步；完成态显示「返回探索」，点击回到 `/`，并展示首读推荐与「开始阅读」；首页运行态出现指向 `/ingest` 的「新建采集」；设置首读 sessionStorage 后任务弹层完成行渲染主链接 + 「开始阅读」（`/wiki/black-death?s=world-history`），无嵌套 `<a>`，方向键可在链接间移动。 |
| P1-4 | 暗色英文首页：`Due for Review 5` 默认显示 3 条卡片，点击 `Show all (5)` 展开全部（按钮切为 `Show less`，`aria-expanded=true`）；`Recently updated` 列表复用阅读进度环，链接保持从头打开。 |
| P2-1 | 通过界面选择导出的 `world-history.zip` 触发 409，弹出「主题标识已被占用」对话框并预填 `world-history-2`，提示合法；空值/中文/已占用 slug 禁用确认并显示对应原因；取消可关闭。二次冲突等错误展示路径由 `import-conflict-dialog.test.tsx` 与 `subjects-import.test.tsx` 覆盖。 |
| P2-2 | 文件模式一次选入 a/b/a 三个文件后显示「已选择 2 个文件」（去重、保序），再追加 c 与重复 b 后顺序为 a/b/c；「清空已选」清空列表；提交后进入任务视图，点击「继续添加」回到「自动」页签且输入框为空。 |
| P2-3 | 1440 浅色中文：侧栏底部按钮为 `.tip` 向上气泡且无 `title`，悬停未见裁切；探索关联行含直达链接且无嵌套交互元素；`⌘K` 输入 `>` 只显示 8 条快捷指令，输入「黑死病」显示 Wiki 页面与 Sources 分组。暗色英文 390×844：探索直达链接可见（`opacity: 1`），无横向溢出；命令面板英文指令与来源分组正常。 |

### 6.5 未验证项与风险

- 变体练习（`/api/quiz-variant`）与 `onRecorded` 变体路径需要真实 LLM 配置，隔离环境未配置模型，未做浏览器端真实生成；KaTeX 渲染与历史自评回显由单测覆盖。
- P2-1 的二次冲突/其他服务端错误横幅未在浏览器中实际触发（客户端校验会先拦截已知冲突），由组件与页面单测覆盖。
- 隔离验收使用播种的 job/event/checkpoint 数据，未运行真实 worker 采集流程；因此采集切篇/完成态只验证前端查询与渲染行为，未验证真实 LLM 写作进度。
- 评审修复后的最终验证（`ac453667` 之后）未重跑浏览器端手动验收；改动集中在服务端指纹读取、变体匹配条件、信息页签文本与未使用导入，已由全量单测、类型检查、lint 与隔离构建覆盖。
- 浏览器验收的 390×844 通过 CDP 设备模拟完成；普通窗口缩放受 Chrome 最小宽度限制，最小仅到 500px。
- `npm run lint` 存在 22 条既有未使用变量警告（分布于 `src/hooks/use-profile.ts`、`src/server/db/repos/research-provenance-repo.ts` 及既有测试文件）；合并后复核清理了 4 条本次引入的未使用变量警告（`use-ingest-preview.ts`、`reading-notes.test.tsx`、`use-ingest-preview.test.tsx`）。

### 6.6 已知边界与 Minor

- `P2-1` 的 `sanitizeSubjectSlugInput` 会把非法字符替换为连字符，输入如 `bad slug!` 会得到 `bad-slug-` 并被视为合法（既有 `SUBJECT_SLUG_RE` 允许末尾连字符）；本次未改变既有 slug 规则。
- `P0-4` 对照容器查询阈值保持 760px，但测量对象改为纸面外框（808px @1440）；极窄桌面抽屉打开时按实际容器宽度自动回退上下排列。
- `P0-2` 变体练习的富文本渲染复用 `renderMarkdown`，不传 `interactive`，因此变体题干/答案内不会出现嵌套测验块或额外交互。
- `P0-3` 完成态过渡占位依赖切到 completed 前已存在 preview 数据（规格内从 streaming 进入的路径满足）；若某查询从 queued 直接到 completed 且从未有 preview，理论上可能短暂落到 done 回退态，未构造出实际触发序列，后续留意。

### 6.7 独立评审与修复

- **初评**（不继承实施会话历史的子代理，基准 `d7083130`，范围至 `fe9fc094`）：无 Critical；1 条 Important、4 条 Minor；结论为需修复后合入。
- **Important**：`GET /api/mastery?slug=` 的 `recent` 走 `listForPage`，而该查询未读取 `detail_json`，导致自评记录始终没有 `questionFingerprint`，`latestQuizGrade` 的指纹回退在生产链路不可达；原测试用手工注入字段掩盖。已在 `ac453667` 修复：`listForPage` 读取并校验 `questionFingerprint`（非自评、截断或非法详情安全降级），补充 `evidence-repo` 真实 SQLite 回归与 `/api/mastery?slug=` 透传契约测试。
- **Minor**：
  1. 首页遗留未使用的 `withSubjectParam` 导入与 `formatDate` 解构 —— 已删除。
  2. 信息页签最近证据直接显示内部锚点（题目哈希 / `variant:` 结构）—— 已移除，仅显示证据类型与日期，并补断言。
  3. 完成态过渡占位依赖 `prior`（推测项）—— 未构造出失败序列，记入 6.6 待留意。
  4. 变体证据沿用父题指纹，指纹回退生效后原题与变体会互相串显 —— 已修复：指纹回退仅用于原题，变体仅按自身锚点匹配；变体证据仍保留父题指纹供练习报告配对。补充回归测试先失败后通过。
- **修复后验证**：`npm test -- --minWorkers=1 --maxWorkers=4`（513 文件 / 5105 测试）、`npx --no-install tsc --noEmit`、`npm run lint`、隔离环境 `npm run build`、`git diff --check` 均通过。
