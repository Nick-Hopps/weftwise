# 阅读页切换与滚动性能优化规格（P0 / P1 / P2）

- **基线提交**：`54ad2e45`（`main`）
- **开发分支**：`perf/reading-page-performance`
- **隔离工作树**：`/Users/nickhopps/Documents/playground/weftwise/.claude/worktrees/weftwise/reading-page-performance`
- **实测基线**（桌面 `1440×900`，`transformer-architecture` → `multi-head-attention`，29.1 KB Markdown / 553 公式 / 4 Mermaid）：
  - 单次切页触发 **7 个 Long Task，累计阻塞 1,055 ms**（峰值 **291 ms** + **423 ms**）；
  - 页面 DOM **43,831 节点**（`.wiki-prose` 占 42,882）；
  - 浏览器阶段：`UpdateLayoutTree` 302.9 ms（400 次）、`Layout` 166.9 ms（357 次）、强制同步回流 332 次（205.5 ms）；
  - 滚动帧耗时 **22–36 ms（28–45 FPS）**；
  - RSC 负载 **147.9 KB**，其中无用 `rawContent` 占 **60.9 KB（41%）**。

---

## 一、目的与项目原则核对

本次优化聚焦文章阅读页（`/wiki/[...slug]`）的**切页卡顿、二次全量解析与卸载重建、高公式密度页面的 DOM/Fiber 膨胀、Mermaid 抢跑回流、滚动掉帧与 RSC/API 冗余**，按 **P0（消除主线程大卡顿）→ P1（消除级联重渲染与滚动掉帧）→ P2（网络与服务端瘦身）** 三档收口，在不改变既有阅读交互语义、选区/高亮坐标与安全隔离边界的前提下，将切页与滚动体验拉回流畅区间。

### 项目原则核对

- **内容质量优先**：公式、Mermaid、测验自评、高亮与深入解释卡片的呈现与交互语义保持 100% 一致；不降级 KaTeX 渲染质量或省略 MathML 无障碍/复制能力。
- **完全 AI-Native**：零新增模型调用、零新增数据库表或迁移。
- **护栏和校验保持轻量**：不新增重型运行时依赖或复杂状态机，仅通过 React 边界收敛、轻量 DOM 注入、视口懒渲染与选择器细化消除冗余开销。

---

## 二、全局约束与不变量

1. **选区与高亮坐标不变量**（`src/lib/selection-text.ts`、`src/components/wiki/highlights-layer.tsx`）：
   - 顶层块必须继续保留 `data-md-block-start` / `data-md-block-end` 精确 UTF-16 偏移。
   - `visibleTextOf()` 跳过 `.katex-mathml` 的语义不变；公式复制按钮不得向正文注入可见文本节点（防止污染块内文本坐标，见 `reading-media.test.tsx`）。
   - 链接内的图片与行内公式仍保持原链接手势，不嵌套 `<button>`。
2. **`renderMarkdown` 能力隔离不变量**（`src/components/wiki/page-renderer.tsx`、`src/lib/markdown-client.ts`）：
   - `interactive` 仍只能由最外层阅读页（`WikiReadingView`）显式授予，编辑器预览、Chat、Source 查看器等非阅读消费方不得长出判分按钮、历史自评或媒体复制按钮。
   - `<QuizBlock>` 不得直接依赖 `QueryClientProvider`，历史自评与 `onRecorded` 保持纯 props / 轻量 React Context 注入。
   - 保持 `quiz-history.test.tsx` 中直接调用 `renderMarkdown(md, undefined, { interactive: { ..., previousGrades, onRecorded } })` 的向后兼容。
3. **明暗主题、无障碍与多语言**：
   - 兼容浅色/暗色主题、`prefers-reduced-motion`、键盘操作与现有 `reading-media.test.tsx`、`quiz-history.test.tsx`、`mermaid-svg.test.tsx`、`reading.test.tsx` 等全部测试契约。

---

## 三、详细需求规格

### P0 · 消除切页主线程大卡顿（3 项）

#### P0-1：断开 `mastery` 与 `renderMarkdown` 的耦合 + 稳定 `rehypeReact` 组件引用

- **现状缺陷**：
  1. `src/hooks/use-page-mastery.ts` 的 `previousGrades` 依赖 `[mastery]`，`/api/mastery` 返回后即便无测验记录也生成新数组引用 `[]`。
  2. `src/components/wiki/wiki-reading-view.tsx` 将 `mastery.previousGrades` 放入 `interactive` 的 `useMemo` 依赖，导致 `PageRenderer` 的 `useMemo(() => renderMarkdown(...), [content, titleSlugMap, interactive])` 在切页后同步**再跑一遍全量 Markdown + KaTeX 解析（+125 ms）**。
  3. `src/lib/markdown-client.ts` 每次调用 `renderMarkdown()` 都在 `rehypeReact` 的 `components` 内联新建 `WikiLinkAnchorRenderer`、`AssetImageRenderer`、`MermaidRenderer`、`CalloutRenderer` 闭包，导致 React 判定组件类型变更，将所有 `MermaidDiagram`、`WikiLink`、`QuizBlock`、`div`、`img` 整棵子树**卸载并重建**（实测 +423 ms 卡死）。
- **目标行为**：
  1. **引入轻量 `QuizMasteryContext`**（置于 `src/components/wiki/quiz-block.tsx` 或独立轻量模块）：
     - 承载 `{ previousGrades?: QuizEvidenceRecord[]; onRecorded?: () => void }`。
     - `WikiReadingView` 在 `<PageRenderer>` 外层提供该 Context（直接传 `mastery.previousGrades` 与 `mastery.invalidate`），而传给 `PageRenderer` 的 `interactive` **仅包含稳定身份字段** `{ pageSlug: slug, subjectSlug: props.subjectSlug }`（不再依赖 `mastery.previousGrades`）。
     - `QuizBlock` 内部优先读取 `interactive.previousGrades ?? masteryCtx?.previousGrades` 与 `interactive.onRecorded ?? masteryCtx?.onRecorded`——既彻底消除 `/api/mastery` 返回后重跑 `renderMarkdown`，又 100% 兼容现有直接传 `interactive.previousGrades` / `onRecorded` 的单测。
     - `usePageMastery` 在无 quiz 证据时返回模块级稳定空数组 `EMPTY_GRADES`。
  2. **稳定 `markdown-client.ts` 的 `components` 引用**：
     - 将 `WikiLinkAnchorRenderer`、`AssetImageRenderer`、`MermaidRenderer`、`CalloutRenderer` 提升为模块顶层命名组件，通过一个轻量只读 React Context（如 `MarkdownRenderContext`，承载 `interactive`、`previewImage`、`source` 等）或稳定 props 读取上下文，不再在 `renderMarkdown()` 内每次新建函数组件类型。
     - 验证：当 `renderMarkdown` 被再次触发（如正文刷新）或 `mastery` 异步返回时，`MermaidDiagram` 等子组件**不被卸载重建**；`mastery` 返回时 `renderMarkdown` **不重新执行**。
- **涉及文件**：`src/hooks/use-page-mastery.ts`、`src/components/wiki/quiz-block.tsx`、`src/components/wiki/wiki-reading-view.tsx`、`src/components/wiki/page-renderer.tsx`、`src/lib/markdown-client.ts`。

#### P0-2：KaTeX 静态 HTML 叶子化 + 公式渲染与复制轻量化

- **现状缺陷**：
  1. `rehype-katex` 输出的 `.katex` 子树包含海量纯静态 `<span>`/`<math>`/`<mrow>` 节点（`multi-head-attention.md` 达 54,712 HAST 节点），经 `rehype-react` 全部转成 React Fiber 节点，挂载/卸载耗时 ~158 ms。
  2. `src/lib/reading-media.ts` 与 `src/components/wiki/reading-media.tsx` 为页面中每一个行内和块级公式都包裹 `ReadingFormula` + `CopyTool`（553 个公式 → 1,106 个 React 组件、553 个 `useEffect`、553 个 `<button>` 与 553 个 Lucide `<svg>`）。
- **目标行为**：
  1. **KaTeX 叶子化渲染（消除 ~40,000 React Fiber 节点）**：
     - 在 `markdown-client.ts` 中，对 `math` / `math-inline` / `language-math` 节点直接调用 `katex.renderToString(tex, { displayMode, throwOnError: false })`（带模块级有界 LRU 缓存，key 为 `${displayMode ? 'D' : 'I'}:${tex}`，容量如 2,000，切页复访同公式零重算），生成单个自定义元素（如 `<katexleaf html="..." display="..." tex="..." />`），由模块顶层 `React.memo` 组件通过 `dangerouslySetInnerHTML={{ __html: html }}` 渲染。
     - 保留 `.katex` / `.katex-mathml` / `.katex-html` 与 `annotation[encoding="application/x-tex"]` 的完整输出结构，确保样式、`visibleTextOf()` 跳过 `.katex-mathml`、以及 KaTeX 排版与此前逐像素一致。
     - 确认安全边界：仅将 `katex.renderToString` 产出的 HTML 注入 `dangerouslySetInnerHTML`，不开放 `allowDangerousHtml` 给用户 Markdown。
  2. **公式复制轻量化**：
     - 块级公式（`display: true`，每页通常 10–50 个）可继续保留 `ReadingFormula` 内的复制按钮。
     - 行内公式（`display: false`，每页可达 300–500+ 个）去掉默认挂载的 `CopyTool` 组件实例与内联 `<svg>`，改用**懒挂载或单容器事件委托 / hover-focus 激活**（或轻量纯 `<button>` + 仅交互态实例化）：
       - 必须满足现有契约：`reading-media.test.tsx` 中 `screen.getAllByRole('button', { name: 'Copy LaTeX' })` 的行为与无障碍语义需明确处理——**优先采用零 Hook 轻量化方案**：行内公式不挂 `ReadingFormula` + `CopyTool` 两个带 `useState`/`useEffect`/`useI18n` 的组件，而是由父级阅读容器（或统一轻量静态 `<span className="reader-inline-math">` + 静态 `<button type="button" data-copy-math aria-label=...>`，文本/状态通过容器级事件委托统一处理，图标用轻量化 CSS/共享符号或按需切换），**彻底消除 500+ 个 `useState` / `useEffect` / `useI18n` 订阅**；若某处测试依赖点击后 `aria-label` 变为 `Copied` / `Copy failed. Retry`，事件委托更新该按钮的 `data-copy` 与 `aria-label`/`title` 即可完全兼容所有既有单测。
     - 链接内的行内公式继续不生成复制按钮（遵循 `reading-media.test.tsx` 契约）。
- **涉及文件**：`src/lib/markdown-client.ts`、`src/lib/reading-media.ts`、`src/components/wiki/reading-media.tsx`、`src/components/wiki/page-renderer.tsx`、`src/app/globals.css`。

#### P0-3：Mermaid 视口懒渲染（`IntersectionObserver`）+ 消除暗黑模式双渲

- **现状缺陷**：
  1. `src/components/wiki/mermaid-svg.tsx` 在挂载时立即并发渲染文章内所有 Mermaid 图（即便位于多屏之下），在 43k 节点文档中触发 320 次 `getBBox()` 强制样式重算与布局（~130 ms）。
  2. `darkMode` 初始硬编码为 `false`，暗黑模式下先按亮色渲染再被 `useEffect` 翻为 `true` 重画一遍。
- **目标行为**：
  1. **同步初始化 `darkMode`**：使用 `useState(() => typeof document !== 'undefined' && document.documentElement.classList.contains('dark'))`，避免暗黑模式下双次渲染（SSR 下 `typeof document === 'undefined'` 返回 `false`，与现有行为一致）。
  2. **视口懒渲染**：
     - 新增可选 prop `eager?: boolean`（预览弹窗 `MermaidPreview` 传 `eager`，正文默认 `false`）。
     - 非 `eager` 且环境支持 `IntersectionObserver` 时，仅当占位容器进入视口附近（如 `rootMargin: '300px 0px'`）才触发 `mermaid.render()`；一旦渲染完成即断开观察，滚出视口不卸载已渲染 SVG。
     - 若运行环境无 `IntersectionObserver`（如部分 jsdom 测试），直接立即渲染，保证现有 `mermaid-svg.test.tsx` 零回归。
  3. **模块级 SVG 缓存**：对 `(darkMode, code)` 做轻量有界缓存（如 LRU 32 条），回退/切回已看过的文章直接复用 SVG 字符串，避免重复 `mermaid.render()` 与 `getBBox()` 回流。
- **涉及文件**：`src/components/wiki/mermaid-svg.tsx`、`src/components/wiki/mermaid-preview.tsx`。

---

### P1 · 消除级联重渲染与滚动掉帧（4 项）

#### P1-1：`Shell` 与 `Header` 改为细粒度 `useUIStore` selector 订阅

- **现状缺陷**：`src/components/layout/shell.tsx`（L40–60）与 `src/components/layout/header.tsx`（L150）调用 `useUIStore()` 无 selector 整库解构。每次切页 `PageSubjectSync` 写入 `rememberPage()` 更新 `lastPageBySubject`，导致 `Shell`、`Header`、`Sidebar` 全员重渲染。
- **目标行为**：
  - `Shell` 与 `Header` 改为细粒度 selector（或 `useShallow`）仅订阅实际使用的状态字段，排除 `lastPageBySubject`、`pendingChatReference`、`askAiPosition` 等无关字段变化引起的重渲染。
  - `rememberPage` 在目标 `lastPageBySubject[subjectId] === path` 已相同时跳过 `set()`，避免无意义的状态更新与 `localStorage.setItem`。
- **涉及文件**：`src/components/layout/shell.tsx`、`src/components/layout/header.tsx`、`src/stores/ui-store.ts`。

#### P1-2：消除切页时 `split` 首帧抖动与 `ContextPanel` 无谓卸载

- **现状缺陷**：
  - `WikiReadingView` 的 `split` 首帧为 `null`，在 `useEffect` 读 `localStorage` 后翻为 `false`，触发二次渲染并延迟 `useReadingSession` / `useReadingResizeAnchor`。
  - 切页经过 `loading.tsx` 时 `reportReader(null)` 使 `readerReady` 短暂为 `false`，卸载右侧 `ContextPanel` 并清空 `ReadingDock` slots，RSC 到达后再重建，引发多轮 Context 广播。
- **目标行为**：
  - 无来源页面（`!canSplit`）直接跳过 `split === null` 等待态，`layoutReady` 首帧即为 `true`（`canSplit` 为 `true` 时保留 hydration 安全读取）。
  - 在 `Shell` 中，当处于 `/wiki/` 文章路由间切换（`reading` 保持 `true` 且 `currentSubjectId` 未变）时，避免仅因过渡态短暂卸载 `ContextPanel` 外壳（仍严格遵守跨主题隔离不变量：主题切换或离开 `/wiki/` 时立即清理/不查错页）。
- **涉及文件**：`src/components/wiki/wiki-reading-view.tsx`、`src/components/layout/shell.tsx`。

#### P1-3：消除滚动期同步强制回流与无效重绘

- **现状缺陷**：
  1. `src/components/wiki/use-reading-resize-anchor.ts` 在 `scroll` 回调里同步执行多次 `getBoundingClientRect()`，未做 rAF 合并。
  2. `src/components/wiki/highlights-layer.tsx` 在 `container` 上以捕获阶段监听 `scroll`，分栏模式下 `container` 自身垂直滚动时每帧都触发完整 `paint()`（`getClientRects` + `getComputedStyle` + `overlay.replaceChildren`）。
  3. `src/components/shared/scrollbar-autohide.tsx` 在 rAF 循环中每帧 `querySelectorAll` 并修改 `style.top/left/height`（触发布局）。
- **目标行为**：
  1. `useReadingResizeAnchor` 的 `scroll` 监听通过 `requestAnimationFrame` 合并，每帧最多测量一次；unmount 时 `cancelAnimationFrame`。
  2. `HighlightsLayer` 的捕获阶段 `scroll` 监听过滤 `event.target === container`（容器自身垂直滚动不改变相对容器的内容坐标，仅内层横向滚动器如 `pre` / `table` / `.katex-display` 滚动才需要 `schedule()`）。
  3. `ScrollbarAutohide` 改用 `transform: translate3d(left, top, 0)` 定位滑块，仅在 `thumbH` 变化时写 `style.height`，并在非滚动静止帧避免无谓的 DOM 写入。
- **涉及文件**：`src/components/wiki/use-reading-resize-anchor.ts`、`src/components/wiki/highlights-layer.tsx`、`src/components/shared/scrollbar-autohide.tsx`。

#### P1-4：右侧 `ContextPanel` 轻量化（`?view=meta` + `readingMetrics` 复用）

- **现状缺陷**：`ContextPanelContextTab` 请求 `GET /api/pages/[slug]` 拉回完整 `content` + `raw`（~120 KB），且每次渲染未 memo 化地跑 `readingMetrics()`。
- **目标行为**：
  - 在 `src/app/api/pages/[...slug]/route.ts` 新增 `?view=meta` 轻量只读视图，返回 `slug`、`subjectId`、`subjectSlug`、`title`、`frontmatter`、`wordCount`（服务端用 `readingMetrics(doc.body).words` 计算）、`outgoing`、`backlinks`，不下发 `content` 与 `raw`。
  - `ContextPanelContextTab` 改调 `/api/pages/${slug}?view=meta` 并直接使用返回的 `wordCount`（保留兼容兜底）。
- **涉及文件**：`src/app/api/pages/[...slug]/route.ts`、`src/components/layout/context-panel-context-tab.tsx`。

---

### P2 · RSC 负载瘦身与重复解析消除（2 项）

#### P2-1：移除 `WikiPage` → `WikiReadingView` 的无用 `rawContent` prop + `React.cache` 去重 `locatePage`

- **现状缺陷**：
  - `src/app/(app)/wiki/[...slug]/page.tsx` 序列化并下发 `rawContent={serializeWikiDocument(doc)}`（占 RSC 负载 41%，60.9 KB），但 `WikiReadingView` 与 `PageRenderer` 完全不使用。
  - `generateMetadata` 与 `WikiPage` 同一次导航各自调用 `locatePage`。
- **目标行为**：
  - 移除 `page.tsx` 向 `WikiReadingView` 传递 `rawContent`（保留 `PageRendererProps` 上的可选 `rawContent?: string` 兼容签名）。
  - 用 `React.cache` 包装 `locatePage`，使 `generateMetadata` 与 `WikiPage` 在同一次 RSC 请求中复用查询结果。
- **涉及文件**：`src/app/(app)/wiki/[...slug]/page.tsx`。

#### P2-2：消除客户端 `extractArticleToc` 二次 `remarkParse`

- **现状缺陷**：`WikiReadingView` 调用 `extractArticleToc(props.content)` 在客户端额外跑一遍 `unified().use(remarkParse)`，而 `PageRenderer` 内的 `renderMarkdown` 又跑一遍 `remarkArticleHeadings`。
- **目标行为**：
  - 在服务端 `WikiPage` 计算 `tocHeadings`（或在 `page.tsx` 复用单次解析）作为可选 prop `headings?: ArticleTocHeading[]` 传给 `WikiReadingView`；`WikiReadingView` 优先使用 `props.headings`，缺省时再回退 `useMemo(() => extractArticleToc(props.content), [props.content])` 保持单测/独立调用兼容。
- **涉及文件**：`src/app/(app)/wiki/[...slug]/page.tsx`、`src/components/wiki/wiki-reading-view.tsx`。

---

## 四、建议实施顺序与最小提交拆分

按「先写失败测试 → 最小逻辑实现 → 验证通过 → 本地 commit」推进：

1. **Batch 1（P0-1）**：`QuizMasteryContext` + `EMPTY_GRADES` + `markdown-client.ts` 顶层稳定组件引用；新增测试验证 `mastery` 异步到达时不重跑 `renderMarkdown` 且不卸载 `MermaidDiagram`。
2. **Batch 2（P0-2）**：KaTeX 叶子化（`katex.renderToString` + LRU 缓存 + `dangerouslySetInnerHTML`）+ 行内公式复制轻量化；确保 `reading-media.test.tsx`、`selection-text`、`highlights-layer` 全通过。
3. **Batch 3（P0-3）**：`MermaidSvg` 同步 `darkMode` 初始化 + `IntersectionObserver` 懒渲染 + SVG 缓存；补齐懒渲染与暗黑模式单次渲染测试。
4. **Batch 4（P1-1 + P1-2）**：`Shell`/`Header` 细粒度 store selector + `rememberPage` 幂等保护 + `split` 无来源首帧就绪与 `ContextPanel` 切页稳定挂载。
5. **Batch 5（P1-3 + P1-4）**：`useReadingResizeAnchor` rAF 合并、`HighlightsLayer` 过滤容器自身垂直滚动、`ScrollbarAutohide` 改用 `transform` + `GET /api/pages/[...slug]?view=meta`。
6. **Batch 6（P2-1 + P2-2）**：移除 `rawContent` 死传输、`React.cache(locatePage)`、服务端下发 `headings` 消除客户端二次 `remarkParse`。

---

## 五、验收标准

1. **TDD 先行**：所有核心行为改动（P0-1/2/3、P1-1/3/4、P2-1/2）均有对应自动化单测覆盖，先红后绿。
2. **自动检查（退出码全为 0）**：
   - `npm test`（或 `npx vitest run --minWorkers=1 --maxWorkers=4`）全量通过；
   - `npx --no-install tsc --noEmit` 零错误；
   - `npm run lint` 零错误。
3. **性能回归核验（如环境允许）**：
   - 对比 `transformer-architecture` → `multi-head-attention` 切页：确认不再出现第 2 次 `renderMarkdown` 与 `mermaid-node-replaced`；RSC 负载不含 `rawContent`；长文滚动无 `HighlightsLayer` 垂直滚动全量重绘。
4. **Git 规范**：
   - 在 `perf/reading-page-performance` 分支按最小逻辑变更提交（英文类型前缀 + 中文一句话标题），**不推送、不合并、不删 worktree**，完成后向 Nick 汇报变更摘要与验证结果。

## 六、实现与回归记录（2026-12-23）

在独立工作树按[执行计划](../plans/2026-12-23-reading-page-performance.md)完成六批。Batch 5 将滚动与接口拆成独立提交。复核中发现两处边界问题，各自增加失败用例后修复。后续独立评审见第七节。

| 批次 | 修前失败证据 | 实现与回归重点 |
|---|---|---|
| 1 | 掌握度到达后解析两次，正文刷新替换图表节点，空记录引用变化 | 历史经 QuizMasteryContext 注入，保留显式 props 优先级。测试走真实 PageRenderer，验证只解析一次、原图表仍在、自评失效回调正常 |
| 2 | 重复公式跨两次渲染调用 KaTeX 六次，行内按钮各有 SVG | 在 HAST 阶段仅提取 TeX 和模式，由 memo 叶子调用 KaTeX，双模式共用 2,000 项 LRU。相同用例只计算两次。保留 MathML、块坐标和链接手势。按钮用 React 委托事件，共用无文字模板 |
| 3 | 屏外图表未观察即绘制，暗色首绘不稳定，图表顶层偏移丢失 | 进入 300px 范围后激活，预览直接激活。按明暗和源码缓存 32 份 SVG，复用时更新渲染 ID。验证暗色、回切、预览缩放与 UTF-16 块锚点 |
| 4 | rememberPage 引起路由重读，loading 卸载停靠面板，无来源页读取分栏偏好 | 原有 layoutReady 已覆盖无来源页。本次跳过读取与额外状态变化。停靠外壳和槽位保留，页面身份未就绪时移除详情查询。主题 ID 或 slug 不符时清理 |
| 5 | 同帧两次同步测量，自滚动替换色带，静止帧扫描弹窗，信息请求带回 raw 与 content | 滚动按帧合并，同帧换栏保留最后位置。仅内层滚动重画色带。滑块按位移和高度变化写入，用 DOM 变化使弹窗缓存失效。meta 缓存可从完整详情初始化，避免反向污染聊天的正文缓存 |
| 6 | metadata 与页面定位两次，传入 rawContent，提供目录时客户端仍执行解析 | React.cache 以 slug 和显式主题为参数。单测模拟单请求缓存，检查同名跨主题分离。服务端下发 headings，空目录也跳过解析，缺省时保留回退 |

复核时，在路由更新前先切换活动主题，禁用的查询仍可命中另一主题同名页的自评。改用服务端阅读身份关联历史。另一个用例在文末增加段落后，原公式的 Range 文本从 `p+q` 变为空。稳定复制按钮模板引用后，Range 与原 MathML 节点都得到保留。

### 初评前验证

| 命令 | 结果 | 退出码 |
|---|---|---|
| `npx vitest run --minWorkers=1 --maxWorkers=4` | 513 个文件，5,124 项全部通过 | 0 |
| `npx --no-install tsc --noEmit` | 无类型错误 | 0 |
| `npm run lint` | 无错误，23 条未使用变量警告均在本次未改动文件 | 0 |
| `npm run build` | 生产构建通过。首次受限环境无法解析 Google Fonts 域名，允许字体下载后成功 | 0 |

### Chrome 样本核验

本地生产构建，隔离浏览器上下文，视口 1440×900。临时 SQLite 和 vault 只含指定两篇文章及目标页 5 张图片，未复制其余关系网和个人阅读数据。从侧栏由 `transformer-architecture` 切到 `multi-head-attention`。首次试跑缺图片，补齐后重测，以下只列图片完整的结果。

- 点击后观察 3.2 秒，初评前构建的 PerformanceObserver 记录到 1 个长任务，时长 98 ms。稳定复制按钮引用前的完整样本为 1 个 116 ms。规格基线为 7 个长任务，未在同一隔离环境重跑旧构建，不能用两次时长推算稳定收益。
- 实际导航的 RSC 解码后为 68,311 字节，含 headings，无 rawContent。目标页默认 API 为 122,240 字节，meta 为 1,166 字节且无 content 和 raw。关联数随样本库变化。
- 目标页共 553 组 KaTeX 和 MathML，511 个行内按钮不含 SVG，42 个块级复制按钮。掌握度请求返回后首个公式与图表占位节点仍在，MutationObserver 未发现图表替换。renderMarkdown 调用次数由自动化测试验证。
- 4 张图首屏均未绘制。滚到第一张时仅该图就绪，滚回顶部后 SVG 仍挂载。预览与正文 SVG 的渲染 ID 不同。
- 从页首连续 120 次 requestAnimationFrame 每次向下移动 20px，帧间隔中位数 8.3 ms、P95 8.6 ms、最大 17.3 ms。该段未经过图表，未测完整长文的手势帧率、强制回流总量或逐像素视觉差异。分栏垂直滚动复用高亮色带由组件回归测试验证。

## 七、独立评审与修复

初评覆盖 `05cccbb5..94d2a55b`。无 Critical，2 项 Important、1 项 Minor，初评暂不通过。另在主审核实时发现 1 项换栏回归。以下各项均先复现再修复。

- **Important · 掌握度重试串主题**（`2eff3fba`）。A 页首次请求失败后，切换到 B 的 store 仍会影响 A 键的重试。请求显式使用缓存键中的 subjectId 和 slug。失败并切换后，两次请求均取 A，A 键只收到 A 数据。
- **Important · 失效详情被当作新鲜元数据**（`2eff3fba`）。聊天缓存失效后，检查器首次挂载的请求次数为零。只从成功且未失效的完整详情初始化，确认失效时立即请求 meta，保留有效缓存复用及聊天隔离。
- **Minor · 明暗回切后图表空白**（`2cd97085`）。亮色成功、暗色失败、亮色缓存命中时容器未挂载。改为失败时清空并隐藏绘图容器，显示源码。回切后复用 SVG 并恢复就绪状态。
- **主审核实 · 同帧滚动与跨断点换栏**（`d924890a`）。将已移除元素的测试矩形按真实布局设为零，复现 655px 位置丢失。通过 ref 解绑在旧列仍连接时补取待处理的滚动锚点，复验恢复至 655px，卸载取消待执行帧。

首次独立复评覆盖 `05cccbb5..80935f6e`。初评三项通过。换栏在旧列同宽时恢复正常，但复评发现 1 项 Important。已有 400px 锚点时滚至 655px，若旧列在同一帧从 780px 缩至 720px，解绑前的尺寸补偿会把两列都写回 400px。修复将当前锚点采样和尺寸补偿分开，解绑时只采样。回归测试覆盖原宽与变宽，断言只写一次且恢复到 655px。

第二次独立复评覆盖 `05cccbb5..e179c27e`，前五个场景通过。另发现 1 项 Important。原列尚未解绑时，滚动帧先执行也会把 655px 写回 400px。新增两种回调顺序的用例，修前均回跳。修复后，滚动帧或 ResizeObserver 先到都优先记录实际移动的位置，并保留后续纯尺寸变化的锚点补偿。

### 最终独立复评与验证

第三次独立复评通过。评审代理未继承会话历史，检查了 `05cccbb5..f4f7f0b8` 完整差异和六项原场景。无未解决的 Critical 或 Important。五次 fix 提交由项目钩子将版本从 1.17.4 升到 1.17.9。

- **Minor · 同帧可能额外采样**。滚动与改宽同帧且 rAF 先执行时，随后到达的 ResizeObserver 可能再测一次。主审用真实 hook 在单块 jsdom 样本复核，块矩形累计读取从 2 次增至 4 次，位置正确。此项记录为非阻塞余项，未调整纯尺寸变化的补偿机制。
- Chrome 隔离用例用 React 挂载实际 hook。原列保留时，`e179c27e` 将 655px 还原为 400px，`f4f7f0b8` 保持 655px。之后块上方增加 30px 并改宽，滚动补偿至 685px，切到主栏后目标块相对视口顶部仍为 -15px。此用例只核验位置，未重跑第六节的整页性能基准。
- 在 `f4f7f0b8` 上运行 `npx vitest run --minWorkers=1 --maxWorkers=4`，513 个文件、5,130 项全部通过。`npx --no-install tsc --noEmit` 无类型错误，`npm run lint` 无错误、23 条既有警告均在未改动文件。三条命令退出码均为 0。
