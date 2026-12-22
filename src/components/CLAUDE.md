[根目录](../../CLAUDE.md) > [src](../) > **components**

# `src/components/` — React UI 组件

## 模块职责

承载前端**所有**视图组件。按"关注点"分目录，对应"The Triad"三联布局（左导航 / 中工作区 / 右上下文）。组件分为两类：

- **设计系统原语**（`ui/`）—— 低粒度、无业务知识，可在任何场景复用。
- **业务组件**（`wiki/ / chat/ / search/ / graph/ / layout/ / shared/`）—— 带具体交互与数据。

## 关键组件一览

### `layout/` — 应用骨架

| 文件 | 说明 |
|------|------|
| `shell.tsx` | 临时模式、移动抽屉和拖动状态。正文声明的主题、页面和当前工作区对齐后才加载桌面检查器，避免切换主题时交叉查询 |
| `workspace-layout.ts` | `resolveWorkspace` 纯布局决策。普通模式按 1024 / 1280 / 1440 断点安排手机、桌面抽屉和停靠。对照临时隐藏两栏，缩窗只限制显示值 |
| `panel-resizer.tsx` | 两侧分隔线共享指针、键盘、双击复位和可访问范围。右栏方向与左栏相反 |
| `use-workspace-shortcuts.ts` / `shortcuts-dialog.tsx` | Shell 按当前平台和页面分发快捷键。侧栏和通用设置均可打开速查，沿用弹层焦点栈。输入、合成、按住、其他弹层及已处理事件不会触发全局动作 |
| `header.tsx` | 内容工具栏提供前进后退、面包屑、布局、任务中心、提问、明暗和阅读上下文。左栏收起与手机布局接管主题切换和搜索 |
| `sidebar-article.tsx` | 按主题清单绘制状态环，当前页显示书签，正文更新用提示点。续读链接显式带目标主题和 `resume=1`。清单失败可重试，不把未加载显示为未读 |
| `sidebar.tsx` | 桌面顶端合并品牌和主题切换，搜索、探索、采集常驻。来源、标签可分别展开，底部为体检、历史、快捷键和设置。底部图标统一使用 `.tip` 上浮气泡（`aria-label`，不再依赖 `title`），窄屏隐藏。页面按 `currentSubjectId` 隔离。页面**保持 `/api/pages` 返回的学习路线顺序、不按标题重排**，分组经 `sidebar-order.ts::groupPagesInOrder`（组内保序、组间按首篇位置）；Sources 对 URL Source 展示 worker 已持久化的网页标题与描述，普通文件也优先使用持久化展示元数据，缺失时回退 filename |
| `subject-switcher.tsx` | 主题菜单按键和点击共用当前可见的入口。选择后由 `useSwitchSubject` 对齐 store 与 cookie，失效相关缓存并刷新。可进入新建或管理主题 |
| `context-panel.tsx` / `reading-dock.tsx` | 目录、批注、关联、信息四页签（批注由正文经 portal 注入）。通过 Portal 复用正文目录和进度，桌面工具栏接收来源对照和编辑动作。阅读模式的调宽与复位不写设备偏好。信息页复用正文的阅读状态、高亮和解释数量、对照入口及主题历史 |
| `context-panel-sheet.tsx` | 手机和窄桌面复用 ContextDrawer。切页或切换主题立即关闭，退场只保留原页面，避免切换期间用旧主题查询新路径。窄桌面抽屉暂时隐藏问答，不卸载对话。 |
| `context-panel-context-tab.tsx` | 关联展示迷你图和出入链。信息展示字词数、时间、标签、来源、本页掌握度与最近证据（只显示证据类型与日期，不暴露内部锚点）；来源行按 `/api/sources` 对齐，命中可点击打开来源对照并选中文档，旁附 `/sources/<id>?s=` 外链，未关联文本保持只读。按主题 ID 和 slug 查询，失败可重试，跨主题链接显示所属主题，身份未解析时不跳转 |
| `ask-ai-floating-panel.tsx` | 无锚点时默认右下，桌面可拖动、键盘调宽高和最小化。1280px 起可停靠在阅读助手处，保留原页签。对照、编辑与专注布局禁止停靠。进入专注或编辑仅在切换时收起停靠问答，仍可主动恢复为悬浮。手机使用底部面板。重复触发只聚焦，不替换聊天实例 |
| `context-panel-chat-tab.tsx` | Ask AI 工作面 memo 边界：尺寸拖动时保持聊天子树稳定，内部复用 `chat-interface`，发问 body 含 subjectId |
| `settings-dialog.tsx` | 桌面双栏、窄屏上下布局。统一 `app-settings` 查询和串行写入。保留未提交的表单，关闭前提醒。排版或内容语言提交失败即使在关闭窗口后仍可重试或还原 |
| `settings-nav.tsx` | 分类支持方向键、首尾跳转和双语检索。搜索不匹配时可一键重置 |
| `settings-content.tsx` | 通用设置含界面与内容语言、本机布局复位和快捷键入口。内容语言提交中和出错时保留所选值，写入仍走同一串行队列。用量按时间及主题筛选。关于页显示构建版本 |
| `settings-categories.ts` | 定义通用、外观与阅读、个性化、AI 与模型、自动化、联网搜索、用量统计、关于织识八类。中英文标题和关键词只用静态文案 |
| `settings-models.tsx` / `settings-model-routes.tsx` | Models 管理本机连接、独立 Codex 登录、任务过滤与逐行保存。取消时显示实际登录结果。单行草稿保留原 revision，占锁可重试，冲突提示重新加载 |
| `settings-appearance.tsx` / `use-reading-preferences.ts` | 预览随输入更新，260 ms 内合并偏好。只移除已获服务端确认且未再修改的字段。关窗时提交，失败可重试或还原 |
| `settings-rows.tsx` / `settings-forms.tsx` | 读者背景、自动化和联网按分类暂存、校验和显式保存。只提交修改字段，联网默认保留密钥，清除要明确勾选 |

### `ui/` — 设计系统

无业务逻辑的原语，基于 `class-variance-authority` + Tailwind + CSS 变量：

- `button.tsx` / `icon-button.tsx`
- `input.tsx` / `kbd.tsx`
- `panel.tsx`（含 `SectionLabel`）
- `tag.tsx`（带 `tone` 变体）
- `separator.tsx`
- `tabs.tsx`
- `switch.tsx` / `segmented.tsx` / `select.tsx`
- `filter-input.tsx` 和 `management-browser.tsx` 提供搜索、按 ID 保持选中和键盘列表。实际容器窄于 680px 时按需打开右侧详情抽屉，叠加治理弹窗时只让顶层响应 Esc。关闭后焦点回到触发行，跨断点不保留抽屉。
- `workspace-page.tsx` —— 知识运维页面共享骨架：统一 1080px 页面宽度、页头、可换行指标区、sticky 工具栏与空/错状态；只承载视觉结构，不读取 Subject 或业务数据
- `motion-disclosure.tsx` 折叠可变高度内容，适用于导航分组、历史记录、体检与引用。初始已展开的列表保持原有高度。
- `overlay-portal.tsx` —— 🆕 全屏遮罩的挂载出口：portal 到 `document.body`（挂载后才 portal，SSR 阶段返回 null）。**写在页面 JSX 里的全屏弹窗必须包它**：`WorkspacePage` 的 `space-y-*`（`> * + * { margin-top }`）同样落在 out-of-flow 子元素上，`fixed inset-0` 的遮罩会整体下移一个间距、盖不住页头（2026-09-11 实测遮罩 `rect.y=28`，视口高 704）；祖先带 `transform`/`filter` 时更会直接劫持 fixed 的包含块。弹窗组件本身不含 portal，才能继续用 `renderToStaticMarkup` 做 SSR 断言

桌面宽度由 Shell 订阅，客户端移动端判断使用 `hooks/use-matches-mobile.ts`，与 lg 断点同步。手机来源经 `OverlayPortal` 在正文上方独立滚动，关闭恢复焦点，目录、进度及读完判定跟随主滚动区。桌面分栏时改为跟随正文列。关闭对读前记录可见 Markdown 块的偏移与位置，换回主区域后按同一块恢复。低于或等于 540px 高度时整条侧栏一起滚动。
设置、主题编辑、移动导航与上下文、搜索、全图、任务详情和问答使用 `hooks/use-dialog-focus.ts`。优先聚焦 `data-initial-focus`，模态面板将 Tab 限制在可见控件中，关闭时恢复入口焦点。桌面问答允许焦点离开。

### 打开与收起

`hooks/use-motion-presence.ts` 的 `useMotionPresence` 接收开关或稳定的状态值。按 `present` 决定是否渲染，将 `props` 绑定到过渡的最外层，并用 `data-motion` 指定样式。关闭后立即设置 inert 与 aria-hidden，失去焦点和交互能力。外层 opacity 过渡结束移除，260 毫秒超时兜底。重开会清除旧监听和计时。减少动态效果时直接移除。需要保持问答流时改为隐藏，保留已挂载的聊天实例。

条件式业务弹窗的显示条件放在 `OverlayPortal` 内部，弹窗使用 `useOverlayMotion` 获取退场状态。只按实际开关启用请求、快捷键和焦点管理。`useDialogFocus` 维护模态层级，登录等子层打开时让底层失活，Esc 只由最上层处理。用 `useDialogSession` 区分前后两次打开的表单，避免复用旧草稿或删除确认。认证字段在关闭时立即清空，切换来源或挑战时独立挂载。主题提交的迟到响应只更新相关缓存，不替下一轮表单关闭或跳转。

共享浮动滚动条 `shared/scrollbar-autohide.tsx` 只在滑块可见时跟随容器，容器隐藏、失活或卸载时立即撤下。每次拖动都直接通知被操作的列。

桌面侧栏和问答的拖动与缩放共用 `hooks/use-pointer-drag.ts`。接手侧栏时读取即时宽度，指针结束、系统取消、失焦、布局切换或卸载时解除监听并还原页面样式。手机问答手势被取消时回到原位。

### `wiki/` — wiki 页面渲染

- `page-renderer.tsx` / `callout-icon.tsx` 渲染正文、元数据和带本地化标题的语义提示。正文默认 18px、1.9 倍行高，标题独立使用无衬线字体。
- `reading-media.tsx` 负责原始代码、LaTeX 复制和图片缩放平移。复制按钮只有图标，额外标签不参与块内文本投影。
- `page-actions.tsx` 在桌面顶部提供编辑和对照，页头来源数可点击，移动端保留编辑入口。
- `reading-progress.tsx` 复用当前滚动位置驱动顶部细线及助手底部百分比，监听主滚动区或对照正文栏。入场动画结束及内容高度变化后重新计算。进度线与跨次最远进度按同一正文范围计算，文末导航不计入分母。
- `hooks/use-reading-session.ts` 负责主题一致性、单篇读取、串行保存与局部重试。来源完整遮盖正文或打开版本对比时暂停阅读计时和读完证据。切后台时等待上一笔保存成功，再按最新 revision 补交剩余位置。新标签定位通道和解释卡编辑按文章保留，不因来源换栏中断。单篇进度查询即使在主题或分栏就绪后才启用，也跳过全局一分钟缓存。打开、返回前台及每 30 秒刷新，写入后由服务端返回值更新当前主题清单。冲突只同步新版本，直到用户再次滚动才重新保存，避免旧请求覆盖新现场。
- `reading-visit.ts` 只累计可见停留，对比正文期间暂停。主动滚动才记中途位置，短文停留 30 秒才读完。新进度与既有掌握度埋点相互独立。
- `reading-tracker.ts` / `reading-position.ts` 按历史现场、章节或搜索目标、未完成续读、页首的顺序定位。先匹配同版块位置或新版唯一指纹，再回退章节和比例。等分栏偏好确定后再定位和记录跨栏锚点。换栏时若旧 DOM 已卸载，用最后一次滚动时的可见几何数据，不能用零高度判读完。自动恢复只记入当前浏览器历史。距下一段不超过 48px 时，历史条目另存段前留白，未匹配原段落则忽略，不传给服务端。搜索跳过隐藏标题和答案。加载期短暂跟踪重排，用户接手时立即停止。换列与跨断点时 `use-reading-resize-anchor.ts` 保留原可见块，包含解释批注重新占位的高度变化。
- `reading-updates.tsx` 按需比较正文，支持暂时关闭、确认与失败重试。阅读中收到新版只提供加载入口，不自动替换选文。
- `article-toc.tsx` 在右栏和抽屉提供当前章节及跳转，未打开时显示紧凑目录，专注时隐藏。抽屉目录点击后即时定位，避免退出时的留白补偿打断平滑滚动。页尾优先保留明确选择但不能贴顶的章节。
- `source-comparison.tsx` / `source-position.ts` 使用原有来源接口和预览组件。桌面按实际宽度在 32%–68% 间调节，展开时保留两列和各文件位置。仅完整本地正文内唯一匹配至少 8 个非空白字符才定位。选文提问只附来源文件身份与文本。退出对照沿用原阅读锚点。
- `html-source-frame.tsx` —— HTML/网页 Source 的 sandbox iframe：上传 HTML 仍加载同源 raw 路由；链接型 URL Source 直接加载远程地址并设置 `referrerPolicy=no-referrer`，始终不开放 `allow-same-origin`，默认禁用脚本，用户显式点击后只增加 `allow-scripts`
- `url-source-preview.tsx` —— URL Source 共用双视图：普通入口默认实时 sandbox iframe，查找选文时优先打开已有的本地阅读正文，两种视图均可手动切换；独立 Source 页和 Wiki Sources 分栏复用，正文缺失/截断都有明确状态
- `mermaid-diagram.tsx` / `mermaid-svg.tsx` / `mermaid-preview.tsx` / `mermaid-theme.ts` —— Mermaid 客户端渲染与主题配置；内联图与全屏预览复用同一 SVG 渲染器，预览解除 SVG 自带的最大宽度，支持 50%–200% 缩放、拖动平移、方向键、0 复位及 Escape/遮罩关闭；使用紧凑 flowchart 参数、浅/深色 palette，并监听根节点主题变化重绘 SVG；Diagram callout 的无卡片图解样式位于 `globals.css`
- `wiki-link.tsx` / `wiki-link-peek.tsx` 悬停 350ms 或聚焦后取真实摘要。失败可重试，成功按来源、目标主题和 slug 缓存 30 秒，最多 100 条。切换、滚动、失焦和 Esc 可取消。卡片与选区浮层共用 `use-reader-popover.ts`，Portal 到正文外，保留原生链接手势。
- `wiki-page-elsewhere.tsx` —— 🆕 当目标 subject 没该 slug 但其他 subject 有时给出"也许在 X 中"提示，链接附 `?s=`
- `tag-link.tsx` 普通标签使用纸签外观，保留原主题的标签链接。
- `frontmatter-display.tsx` 显示标题、标签、最近日期、估算阅读分钟及来源入口。
- `quiz-block.tsx` 中的 Practice 只接受阅读页显式传入的身份和顶层块位置。临时题在原文锚点之外显示。原题与换题共用 Grade，`useAppendEvidence` 用当前阅读页的 subjectSlug 归属自评，在写入成功后才显示已记录。临时题的题干和答案不写入证据。
- `quiz-block.tsx` —— `[!quiz]` callout 的渲染形态：答案折叠开关（用 `hidden` 属性，**六个消费方一视同仁**——「不剧透」是内容呈现决定）+ 判分按钮（**仅传入 `interactive` 时**）。兼容有 / 无答案两种形态：存量页没有 `---`，退化为直接自评。`quizEvidenceFor(outcome, hasAnswer)` 纯函数承载决策 5 的 strength 不对称——揭晓后判对 strong、无答案自评答对 weak、判错恒 strong。揭晓前回显最近一次自评（含带答案折叠的原题）；按锚点或题干指纹匹配时，指纹回退只用于原题，变体只按自身锚点匹配（变体证据仍带父题指纹供练习报告配对，但不在 UI 串显）；变体题干/答案经 `renderRichText` 渲染公式，不依赖 React Query；自评成功后通过 `onRecorded` 失效掌握度查询
- `use-page-read-beacon.ts` 🆕 —— D5 读完埋点：滚动到底（复用 `reading-progress` 已导出的纯函数 `calculateReadingProgress`）**且**可见停留 ≥30s 才发一条 `page-read`，会话内按 `subject:slug` 去重。**不改 `ReadingProgress`**——它是纯展示组件，没有也不该有页面身份
- `page-skeleton.tsx` —— loading skeleton
- `page-editor.tsx` 用 `['editor', subjectId, requestedSlug]` 和 `view=edit` 取得完整原文。Ctrl/⌘ + S 与按钮共用带版本的 PUT，跳过空白、输入法组合、重复键和在途保存。保存回执只清除对应草稿，保存期间的新输入，包括撤销到原文，保留在新基准上。
- `editor-state.ts` 按主题和编辑请求路径在 sessionStorage 保存基准、文本、光标与位置。同一地址的轮询若跟随 308，则保留本地修改并按新路径版本提示对比。新旧草稿分别保存，可以循历史路径取回。CRLF 的原文件偏移换算到 textarea 的 LF 坐标。阅读和编辑之间用只消费一次的 30 秒内存锚点衔接，编辑不写阅读进度。冲突时 `editor-compare.tsx` 用有界逐行比较，超限直接展示全文。合并只接受不重叠的连续改动范围，先检查再另行保存。
- `md-editor.tsx` 通过 `dynamic(ssr:false)` 挂载 `@uiw/react-md-editor/nohighlight` 源码输入框。隐藏工具栏仍会注册原生按键，过滤与工作台冲突的图片和注释命令，保护输入法和选区。`editor-tools.tsx` 提供 Markdown、wikilink、公式、提示块和图表操作。工具按可用宽度缩放，窄栏分两行。编辑、分屏、预览由外部控件切换，常用桌面视图记在设备上。
- `editor-preview.tsx` / `deferred-editor-preview.tsx` —— 编辑器按需富预览：后者把连续输入合并为 400ms 停顿后的一次更新，`yaml` 从同一版草稿读取标量或指向标量的标题，解析失败时尝试共享的全角冒号修复，再由前者复用 `PageRenderer`（**不传 title**→跳过 FrontmatterDisplay、仅正文），与阅读页同管线（wikilink/callout/mermaid/数学公式一致），避免逐键执行完整渲染
- `retitle-notice.tsx` —— 🆕 阅读页一次性 banner：读 sessionStorage `wiki:retitle-notice`（编辑器改标题保存后写入），展示「已同步更新 N 处引用」5s 后消失；`page-editor` 保存 onSuccess 据 PUT 返回的 `referencesUpdated` 写入
- `selection-ask-button.tsx` 提供深入解释、提问、高亮、查找原文和复制。Tab 进入、方向键移动、Esc 收起，颜色按设备记忆。复制取完整选文，模型上下文仍截断，三种选文操作带上原始正文指纹，提问携带原始块范围与选区末行坐标。
- `reading-connections.tsx` 在标题下呈现明确的先修和背景。`reading-footer.tsx` 在正文之外展示真实路线相邻篇目、摘要、估时和最多三条去重关联。跳转带目标主题，缺路线仍可返回探索。
- `use-reading-resize-anchor.ts` —— 观察阅读列和吸顶目录尺寸。按正文块的位置补偿换行，避免面板开合改变阅读段落。
- `wiki-reading-view.tsx` / `explain-cards-layer.tsx` / `explain-card.tsx` 使用稳定的段落挂载点，未匹配批注留在文末。生成支持停止和原卡重试，跨页取消。非本机流超过十分钟提供手动结束，迟到结果无效。编辑冲突保留草稿，卡片已移出原页时暂存为可复制文本直至主动取消。支持单独或全部折叠、编辑和附带引文的追问。删除、并入需二次确认。并入前卡片变化会撤回确认或要求重新查看。例图随正文转存 vault，恢复阅读位置。并入期间保存的新版保留并提示检查，避免重复并入。同卡再次并入成功或手动确认删除后清理对应提示，高亮错误独立保留。未并入卡片和高亮均由 DB 主存。
- `highlight-swatches.tsx` / `highlight-edit-popover.tsx` / `highlights-layer.tsx` —— 选中文本四色高亮：通过划词工具栏展开色板（跨块、块内坐标算不出、或选区超 `HIGHLIGHT_QUOTE_MAX` 时禁用）；上色层按实际排版高度跟随批注伸缩，无高亮时不挂载。上色层是**几何覆盖层**——`Range.getClientRects()` → `lib/highlight-geometry` 按行聚类成等高色带 → 写进容器内一个`absolute/inset-0/z-0/pointer-events-none` 的 `[data-highlight-overlay]` 层（色带 div 由 effect 直接管理，不走 React 渲染）；正文侧 `wiki-reading-layout` 加 `relative z-[1]` 压在色带之上。锚点两级解析——`lib/block-anchor-resolve` 定块、`lib/highlight-range` 在块内按 `quote` + `occurrence` 找区间（搜索文本是**可见文本投影**，跳过 KaTeX 隐藏的 `.katex-mathml`），失配静默不渲染且记录保留；重绘时机 = `ResizeObserver` + `MutationObserver`（rAF 合并、忽略自身层）+ `document.fonts.ready` + 冒泡 `load`，覆盖 mermaid/图片/字体导致的重排。命中判定纯几何（`hitBand`），浮层自身的点击被命中监听放行（`data-highlight-popover`），否则真实浏览器里浮层会在 React 派发 onClick 前被拆掉。点击已有色带打开同一浮层（`role="toolbar"`），提供换色、Ask AI、深入解释、复制高亮文本与移除；支持 Tab、方向键、Home/End 与 Esc 键盘操作
- `page-notes-list.tsx` —— 阅读助手「批注」页签列表：由阅读页汇总本页高亮与尚未并入的解释卡，经 portal 注入、可点击定位，不依赖独立查询。

### `chat/`

- `chat-interface.tsx` 在同主题保留会话。选择引用时记录页面或文件，切页不改写出处。当前文章可单独移除，同文不同块分别保留，再次选择的块移到最后。旧草稿没有版本时仅恢复摘录。只有附加且匹配的正文选文才发块坐标。编辑页读取已保存正文。发送保留原问题、附带摘录的问题和有界引用。消息与待审批操作一同恢复，失败可重试，等待时可以打字。审批回执核对本次请求身份，首轮绑定会话 ID 仍可接收对应回执。更换会话和主题取消旧流，重置确认仍限定发问时的主题。
- `use-chat-draft.ts` 在标签页内按主题与会话隔离未发送草稿、选文和是否附加当前页。收到首张审批或首轮完成时即绑定服务器会话号。失败后不把新输入与旧选区混合，已有下一问时可切换独立的未发送稿件，仅切换当前页开关也保留。正文冲突时，同会话各稿撤下该页失效版本的坐标，最新重选的其他版本不受影响。达到上限后如新选文未加入，明确提示并撤下旧配图位置。Zustand v9 的 `conversationBySubject` 只记会话编号，旧设备在首次离开主题时补记。切换主题立即清理待消费消息与面板状态。
- `chat-toolbar.tsx` —— Ask AI 稳定功能区：当前会话选择 + New/Clear/Save 图标动作统一排列；无内容/生成中只禁用动作，不移除槽位
- `message-stream-batcher.ts` / `message-scroll.ts` —— 流式文本动画帧合并与消息贴底阈值纯逻辑；stop/unmount 会 cancel 未提交帧
- `reset-confirmation-state.ts` —— Chat 重置确认纯状态机：`idle/pending` + `requested/confirm/cancel/unclear` 转换；孤立 confirm 不产生 `shouldReset`，并集中派生 reset intent context
- `pending-action-card.tsx` / `pending-action-state.ts` —— 可访问审批卡片（页面变更/move/标签治理/History/工作流/选区配图）与 actionId 原位替换；配图卡显示完整 Markdown 块、prompt、alt、比例/风格，`applied` 只表示后台任务已启动；受影响页面默认只显示前 8 条
- `conversation-switcher.tsx` —— chat 工具区的当前会话标题下拉 + 重命名 + 删除，React Query `['conversations',subjectId]`；New 由统一工具区持有；菜单支持点击外部/Escape 关闭
- `chat-message.ts` —— Chat 内存消息纯契约与 role-aware 映射：新发送用户消息保留 references，历史 `ConversationMessage` 分别恢复 user references / assistant citations；assistant 侧经 `splitAnswerCitations` 把混存数组拆回 `citations` + `webCitations`（无网页来源时不带该键，与 references 的处理一致）
- `message-list.tsx` —— 消息流渲染；工具活动经共享 `ToolActivityIcon` 渲染 Lucide 语义图标；用户消息按条展示带主题链接的页面或文件与章节摘要；Assistant Sources 保持可折叠（`MessageCitations` 导出供单测），**wiki 页与联网网页同区、图标区分**——wiki 行沿用 router 跳转，web 行是 Globe + 网页标题 + 域名的 `target=_blank` + `rel=noopener noreferrer` 外链（刻意不显示搜索摘要），计数与「≤3 默认展开」按两类总数判断；消息行 memo 化且仅贴底时跟随流式回答
- `save-to-wiki-button.tsx` —— 统一工具区内的稳定图标动作 + 锚定标题输入浮层；tooltip 用 `tip tip-br`（右对齐，见下方 Changelog）；触发 `POST /api/query` with `saveAsPage=true`，body 带 `subjectId` 与 `webCitations`；回答变化时重置旧保存状态；只以服务端 `jobId` 启动任务追踪，不再从 title 提前猜测 slug（冲突后缀由 shared create planner 决定）

### `search/`

- 搜索打开结果后，当前标签页可显式恢复上次关键词、范围和选中项。限域搜索只在原主题恢复。

- `command-palette.tsx` 用 Ctrl/⌘ + K 打开。默认搜索全部主题，面板内可切回当前主题。结果按 `subjectId` 和 `slug` 标识，显示主题名称，同名主题额外显示 slug，带目标主题跳转。搜索词和命中片段交给阅读器一次性定位，同页由阅读器直接处理。跨页禁用路由的默认滚动，避免覆盖匹配段落。支持上下选择、回车、Esc 和失败重试。无输入时同时展示 Pages 与 Sources（各至多 5 条）；输入 `>` 进入指令模式，列出 `lib/command-items.ts` 定义的快捷指令（新建采集、管理主题、体检、版本历史、任务中心、设置、快捷键、明暗切换）；普通输入附至多 4 条匹配指令。关闭时停止搜索请求，保留退出前的结果高度。
- `search-preview.tsx` 在桌面显示实际命中片段，标题命中或最近阅读可按需取节选。新标签使用一次性同源通道传递目标，URL 不含搜索词。无结果时可把问题追加到当前主题输入框。窄于 768px 使用单列。
- `hooks/use-wiki-search.ts` 空输入读取最近阅读。与首页共用同主题重名补路径规则。在 180 ms 防抖前即隔离旧结果。查询词、主题、范围或重试代次改变时取消旧请求。

### `graph/`

- `graph-navigator.tsx` 在当前 Cytoscape 实例内检索标题与 slug。结构模式按真实首标签区分三组，显示摘要和关联。掌握度模式复用相同节点，图例、搜索和证据都在画布外。同名的检索项、关联、选中预览和掌握度标题附页面 slug。导航挂载后重新读取画布尺寸。
- `graph-labels.tsx` 和 `label-placement.ts` 按屏幕像素避让节点、操作区与已放置标题，拥挤时通过列表查看全名。结构模式单击先预览，明确打开才跳转。

- `force-simulation.ts` 在布局冷却、冻结或减少动态效果时停止逐帧计算，拖动可重新启用。阅读侧栏全图在淡出结束后再移动画布。
- `graph-data.ts` 汇总同图内的重复标题，用有效边建立双向邻接索引。孤立与大小按实际关联页面数计算，单向引用也算关联。
- `use-wiki-graph.ts` 管理 Cytoscape 和掌握度，区分加载失败和空数据。失败支持重试。阅读上下文弱化未关联页面，全图概览按可用空间绘制标签。
- `mini-graph-view.tsx` 仅挂在阅读上下文，切换主题时重建。展开时复用实例。`fullscreen-graph.tsx` 统一全屏图例、缩放和窗口适配。Esc 先收起证据再退出。打开节点时携带主题。退出后丢弃尚未返回的掌握度结果。
- `graph-stylesheet.ts` —— `buildStylesheet(theme, mode)` 双模式：`structure` 区分活动、关联和孤立节点；`mastery` 下 `unknown → exposed → mastered` 走同色相（warp）明度 ramp，`struggling` 走 danger 描边（「试过并卡住了」不是「更不懂」，塞进 ramp 会误导），`orphan` 填充让位、focus 层级降级为仅描边；`node[!mastery]` 的兜底不能省——`/api/mastery` 只返回有证据的 slug
- `mastery-layer.ts` —— 图层纯逻辑：`summarizeMastery`（`unknown` 由节点总数减有证据数推出）/ `applyMasteryData`（**只写 node data，绝不重建元素集**——数据 effect 是 `[]` 一次性，改元素会摧毁 cose 布局与力导向模拟）/ `clearMasteryData`
- `mastery-inspector.tsx` 在图谱导航区显示标题、判定、置信度、有效期和原始证据。失败支持局部重试，按主题与 slug 打开文章。

### `dashboard/`

- `continue-reading.tsx` 与 `hooks/use-reading-list.ts` 共享侧栏的主题进度，排除无效记录后取前三篇未读完文章。阅读记录包括已读文章，`reading-art.tsx` 仅装饰卡片。
- `exploration.ts` 按唯一邻居数选起点，同分时取最近更新。只发送标题、摘要、标签、slug、更新时间和有效边。
- `recent-pages.tsx` —— 首页「最近更新」列表：每行复用 `shared/reading-ring.tsx` 展示阅读进度环，记录缺失时省略环。
- `explorer.tsx` 局部图支持拖动节点、平移、缩放、键盘和复位，直接展示最多八个邻居，关联列表保留全部。点选后可继续探索、回退、切页或阅读。按页面身份衔接圆点位置，保留文字和点击区域在目标位置，连续选择会取消旧动效。窄屏将预览移至下方，切主题按 ID 重挂。探索关联行直接链接到目标页（带主题参数），触摸设备上始终保持可见，不嵌套按钮。
- `full-map.tsx` 打开完整图谱时才动态加载，突出当前选中的页面。
- `due-for-review.tsx` 🆕 —— Dashboard「该复习了」清单：`dueAt` 的第一个消费者，React Query `['mastery-due', subjectId]` 拉 `GET /api/mastery?due=1`，列出已到复习期且尚未失效的页。**空 / 失败整体不渲染**（锦上添花的提醒不该给首页添噪，也不该在零证据时占位）。放 Dashboard 而非 Graph 图层：图层是**主动**审计动作（用完即走），承载不了**被动**送达的提醒。导出纯函数 `overdueDays` 便于单测。默认展示 3 条，超出时提供 `Show all (N)` / `Show less` 展开收起（`aria-expanded`）；卡片标题链接保留主题参数并正确编码嵌套 slug

### `subjects/`

- `subject-badge.tsx` 负责主题图标、配色与选择器。`subject-dialog.tsx` 创建时整合名称、增强级别与标识，修改时只提交变化字段，统计刷新不覆盖输入。
- `import-conflict-dialog.tsx` —— 主题 ZIP 导入冲突对话框：预填带后缀的可用 slug，实时校验（空值、非法字符、与现有主题冲突），提供 `suggestSubjectSlug` 与 `validateImportSlug` 纯函数；错误文本 `whitespace-pre-wrap break-words` 完整展示。
- `use-subject-directory.ts` 复用 `subjects-api.ts::fetchSubjects` 和 `['subjects']` 缓存。顶栏、采集、体检、标签及历史使用同一主题名称，读取未完成时回退到 slug。反向链接按来源主题 ID 查表。

### `sources/`

- `sources-view.tsx` 复用 `hooks/use-source-directory.ts` 和侧栏缓存。按选中的来源 ID 请求预览并复用 `wiki/source-comparison.tsx::SourceBody`。网页默认本地正文，实时网页由用户切换。只在未引用且无活动任务时显示重采与删除，冲突保留记录并提示刷新。
- `hooks/use-page-directory.ts` 共享 `['pages', subjectId]`，供标签、历史和当前主题体检查询实际页面。

### `tags/`

- `tags-index-view.tsx` 支持标签或页面搜索、排序和文章摘要预览，查询条件保留在 URL。详情可进入单标签页、打开治理。待检查队列与写入审批仍经 `PendingAction`。
- `tag-review-queue.tsx` —— 无请求的 Review 展示层：按格式变体、非重复单次标签、未标记页面分区；格式变体使用 `Preview merge` 上抛源标签与推荐目标，未标记页面只导航、不复制 metadata 写入能力
- `tag-pages-view.tsx` —— 标签组合浏览：单标签页面列表扩展为摘要/更新时间/关联标签视图，相关标签可叠加为 `with` 条件并在 `Match all / Match any` 间切换；搜索、排序、组合条件同步到 URL
- `use-tag-search-params.ts` / `tags-route-fallback.tsx` —— 两个 Tags 路由共用的 URL 状态更新器与 Suspense 加载态
- `tag-governance-dialog.tsx` / `tag-governance-state.ts` —— Rename/Merge/Delete 意图表单与工作台审批恢复逻辑；表单只请求服务端预览，批准/拒绝复用 PendingActionCard 和通用审批 API；遮罩与其余全屏弹窗同一套配方（`z-command` + `bg-overlay/40` + `backdrop-blur-sm` + 淡入/下滑，经 `OverlayPortal` 挂 body）

### `health/`

- `finding-browser.tsx` 以严重度、类型、路径排序，支持问题类型、处置状态、标题、路径和关键词筛选。只把筛选后的未解决项传给批量动作。`handledFindings` 只展示快照内容和处置任务，近期计数不产生详情。原文证据在详情展示。跨主题仅显示明确的主题与路径，避免同名误认。
- `health-view.tsx` —— 🆕 知识库体检工作台；复用 `workspace-page` 的统一宽度、页头、五项摘要、sticky 工具栏和状态区；消费 `HealthSnapshot.remediations` 驱动逐条/批量动作；**门控粒度是「action + target」而非 action 类型**（target = finding ID 或 `BATCH_TARGET`）：工具栏三个批量按钮互不阻塞、lint 运行中也不禁用（`remediationButtonDisabled` + 只含批量哨兵的 `batchBusyActions`），且**不会被逐条行的点击禁用**；逐条行各自门控，禁用只看「本行是否被在途 job 覆盖」（`coveredFindingIds`，服务端 active jobs 派生）。`submittingTargets` 只覆盖「POST 已发出、active-jobs 未回」这一窗口，`runRemediation` 等两次 invalidate 落地后才 `releaseAction`，避免「锁已放、事实未到」的空窗；批量研究按 `MAX_RESEARCH_BATCH_JOBS=10` 取快照前 N 条并显示 `研究 (10 / 23)`，同一 action 的多个在途 job 由 `selectRecoverableHealthJobs`（**全部保留、createdAt 升序**，队首即 worker 正在跑的那个）驱动单条 SSE 逐个观察（**切换观察头前必须 `reset()` 流**——`useJobStream` 在 jobId 变化时不重置 status，残留终态会让下一个 job 瞬间误判跑完；curate/fix/re-ingest/research 四条流都遵守）；「整理/修复/研究」在自己那一批 pending/running 时原位切为 Stop（research 批量的 Stop 取消整批），**逐条行也有自己的 Stop**（`findFindingJob` 取 jobId，pending 也能取消，只影响自己那一个），刷新恢复出的 active job 同样可取消，失败保留可重试入口；Fix/Curate 完成后仅刷新已物化 postcondition 的 Health 快照投影，不再自动入队 lint；Research job 完成后由 `result.runId` GET 持久化 run，按 candidate ID 批准/忽略并轮询 importing/legacy verifying，终态刷新 pages/lint-latest/active jobs
- `finding-row.tsx` —— 单条 finding 采用稳定的摘要/状态/动作三段布局；`disabledActions` 是**父级按本行算好的**不可点集合（不是「哪些 action 类型在忙」），`runningAction` 命中本行时该按钮原位切为 Square + Stop 并可显示 cancelling；`awaiting-approval` 的 research plan 带 `runId` 且挂了 `onReviewRun` 时渲染 `Review candidates` 并**取代**重复的 `Research topic`（缺 `runId` 不猜测 run 身份，只读视图不渲染入口），长描述折叠时限制两行、展开详情后完整显示，展开按钮始终渲染（无建议 / 原因的行只展开描述，2026-12-02），建议与 plan reason 按需展开；内部 status 映射为用户态文案（如 `awaiting-approval` → `Needs action`）；无 plan 时显示 `Plan unavailable`，不按 finding type 猜测动作；`review-source` 只导航
- `remediation-ui.ts` —— 客户端纯 helper：从服务端 actions 收集 finding IDs、**按 `action + target` 开槽的 action gate**、subject/generation origin 隔离、active job 严格解析与 hydration busy；`readStrictRemediationContext` 返回已校验的 `findingIds`（原先校验完就丢，逐条门控因此只能退化为整类禁用），`coveredFindingIds` / `findFindingJob` 据此从服务端在途 job 派生「哪条 finding 正被处理、它的 jobId 是什么」（动作到 job type 是**一对多**：`research` 横跨 `research` / `research-import`（取文 coordinator）/ `ingest`（采集）三段，只认同名 type 会让后两段在途时判成无人处置；`context.action` 始终是唯一判据，故与 `re-ingest` 不串味），`rowActionDisabled` 收敛单行判定（`hydrationBusy` 仍整类禁用——首次 hydrate 前防的是刷新后重复提交）；恢复 remediation job 只恢复 workflow，不排队修后 lint；统一派生处置按钮的 idle/starting/running/cancelling 四态并解析通用 job cancel 响应（409 按已终态幂等收敛）；Fix 完成摘要只统计 `perFindingOutcomes`，不把 `writes` 解释为 finding 或页面数；同时严格解析 Research job locator/run view，并构造不含 URL 的批准 body
- `research-brief-dialog.tsx` —— 🆕 提示词弹窗（纯展示，不再接收/展示 `topic`——finding 场景下主题就是整段 description，标题下预览只是重复噪声，2026-09-08）：可编辑简报（≤4000 字）→ 「联网搜索」默认不勾（`webSearchConfigured===false` 禁用并提示）→ 确认文案随勾选切换「按提示词采集 / 联网研究」；生成中禁确认、生成失败保留空框可手写。新增 `allowWebSearch`（false 时不渲染联网勾选、确认文案固定「按提示词采集」，采集页「研究主题」Tab 用）与 `confirmError`（确认失败在弹窗内 alert，不关弹窗）两个可选 prop（2026-09-17）；`onRegenerate`（2026-12-02，传了才渲染「重新生成」，生成中 / 确认中禁用，目前只有采集页传）。`health-view` 的 `openBriefDialog` 是两处主动入口（研究待办 / 缺口逐条；工具栏的手动主题入口已于 2026-09-17 迁到采集页）与批量行内入口的共用状态机：无 initialBrief 时同步调 `/api/research/brief`，确认后按勾选走 `/api/research`（带 brief）或 `/api/ingest` 的 prompt 分支；批量「研究」按钮改为一次生成前 N 条的 brief 写 sessionStorage（`lib/research-brief-storage`），`finding-row` 以 `briefState` 显示生成中 / 「查看提示词」入口并取代重复的 Research 按钮。**逐条手动点开也算生成**：`openBriefDialog` 的单条生成落 sessionStorage 时同步把该 finding 的 `briefStates` 记为 ready/failed（空 brief 判 failed，与批量同一判据），否则用户看完提示词点取消，行上还显示「研究主题」，再点又白重生成一份且读不到暂存那份（2026-09-11）
- `research-backlog-section.tsx` / `research-candidates-dialog.tsx` —— 通用 Research backlog 与候选批准；候选以稳定 ID 选择、score=3 默认勾选，只有 awaiting-approval 可勾选；持久展示 importing/verifying/terminal 与 delivery。**awaiting-ingest（取文确认）**：逐篇显示已取到/失败/需登录，失败行「重新获取」、需登录行打开 `IngestAuthDialog`（新 `onSubmit` prop 走 `/refetch` 带凭据），默认勾选全部 fetched，底部「开始采集（N）」调 `/ingest` 入队一个多源 job 并推入全局任务追踪；导入失败时仍提供重试原选择与重新选择原候选
- `postcondition-summary.ts` —— SSE 嵌套 report 运行时守卫与有界提示纯函数（最多三条、每条 180 字符）

**逐条互不阻塞**：服务端按 `remediationContext`（sorted findingIds）算幂等键，不同 finding 建**独立 job**；worker 对非 ingest job 串行独占执行（`decideClaim`），vault 写入另有 vault-mutex。所以并发点击本就安全，客户端不得按 action 类型整类禁用。`persistedBusyActions` / `blockingRecoverableActions` 退为**只供状态文案与运行态呈现**（`workflowBusyActions`），不再参与任何禁用判定。刷新后客户端不知道在途 job 原本是批量还是逐条，`RecoverableHealthJob.target` 按「只覆盖一条 finding 就归给那一条」推断——只影响工具栏是否显示 Stop，行内 Stop 走服务端事实不依赖它；恰好只选一条的批量被推断成逐条是无害的。

**Plan-driven 与只读边界**：Health UI 只渲染 `HealthSnapshot.remediations[finding.id].actions`，批量 Fix/Tidy/Research 也从这些 actions 收集稳定 ID，并提交当前 `data.jobId` 作为 `lintJobId`；批量范围＝**当前可见列表**（`actionFindingIds` 的 findings 参数必传，类型筛选生效时不提交筛掉的条目，计数随之变化）；客户端不维护 finding-type 白名单或备用动作。All Subjects 请求服务端 read-only plans，前端不挂执行/删除回调，保持纯查看。orphan 不提供删除；orphan-source 的 Delete Source 独立于通用 action，保留 armed → 确认的二次点击、来源 in-flight 守卫及专用 DELETE API；404 按已删除幂等收敛，409/500 在工作区显示可操作错误。

**刷新恢复与 subject 隔离**：当前 subject 以 React Query 严格按 `pending → running` 顺序读取 active jobs，避免 claim 窗口遗漏；首次成功 hydrate 前四类 action 安全禁用。合法 Fix/Curate/Research 按 job type 恢复，Re-ingest 还要求严格 context。每个 workflow 按 `createdAt + id` 选最新 job；queued plan 是 active 列表短暂缺失时的兜底，awaiting-approval Research plan 也可恢复已完成 discovery job，再由其 `runId` 读取持久化审批事实。

所有异步请求都捕获 `{ generation, subjectId, scope }` origin；切换 subject/scope 同步作废旧响应、候选 view 和批准幂等键。manual/backlog/remediation Research 共用同步 action gate。批准请求只发 candidate IDs/version/idempotency key；同 selection 的不确定结果保留同一 key 并 GET run 对账，不盲目换 selection 重发。导入阶段 failed run 保留原 finding；重新选择会归档旧审批、解冻同一候选快照并清空旧批准幂等键。普通关闭只隐藏弹窗，显式 Dismiss 才改变 run。importing/verifying 每 2 秒刷新，终态同时失效 pages、active-jobs 与 lint-latest。

### `history/`

- `operation-list.tsx` 复用双栏与窄屏抽屉。版本按 rowid 倒序，用页名和短 SHA 区分。阅读记录按进度清单顺序与现存知识页取交集，已读从头打开，未读完可续读。
- `operation-diff.tsx` 先按文件显示改动和增删数量，依次列出 Wiki、原资料和其它文件。解码 Git 转义的中文路径，完整差异保留原始顺序和转义。请求失败只重试当前版本。
- `revert-button.tsx` —— 🆕 回滚按钮 + 确认弹窗（前向 Saga 还原，**同步 POST 无 SSE/job**；确认文案告知覆盖式语义；成功后 invalidate `['history']`/`['pages']` + `router.refresh()`）

### `shared/`

- `weftwise-mark.tsx` 用三段填充路径绘制双带 w，随品牌色令牌切换亮暗。桌面主题切换器、移动侧栏、首页空状态和设置关于页共用。
- `global-job-tracker.tsx` 为顶栏和首页共享五秒轮询。仅对离开当前摘要的已追踪任务分批补查 ID，包括任务列表每次实际读取到的在途记录。按任务 ID、领取次数和状态去重终态通知。列表没有在途请求时由 `jobs-panel-state.ts` 清理不再追踪的去重记录。成功补查后消费同一轮次的观察，不能让还在等待刷新的旧缓存反复触发终态。首次请求尚未返回时若需更新，取消那笔过时请求后再读。未关闭的失败提示移出近期记录后仍按 ID 核对，取消后收回，补查时正在重试的继续追踪。活动状态或持续补查的旧任务变化时刷新列表，采集结束失效来源，成功的插图触发 `router.refresh()`。失败提示优先于普通成功。
- `task-status.tsx` 提供一致的类型、标题、提交时间和状态文案。`use-tracked-ingest.ts` 只为首页当前运行的任务订阅进度，回放期间以服务端最终标记为准。
- `task-status.tsx` 展示后台已保存篇数，`jobs-panel.tsx` 在完成通知里按本标签页选择查验可读目录，主题、任务和文章匹配后才展示首读直达。
- `jobs-panel.tsx` 与 `jobs-panel-state.ts` 提供顶栏入口、最近五项与任务定位。专注阅读和来源对照隐藏通知，保留需注意状态。登录和重试只能从实际任务详情主动触发。完成行在目录校验通过后提供主链接与独立的首读直达链接（`FirstReadLink`，不嵌套 `<a>`），弹窗内方向键/Home/End 在链接间移动。
- `reading-ring.tsx` —— 复用的阅读进度环 SVG，按最远进度绘制，首页最近更新与阅读入口共用。
- `job-detail-dialog.tsx` 复用调用方的事件和 `tool-activity-icon.tsx` 展示完整日志。失败详情按任务与尝试次数查询，取消单独呈现。

### `tasks/`

- `task-center.tsx` 的主题、状态、关键词和游标由 `/api/jobs?view=center` 处理。`ManagementBrowser` 支持方向键、窄屏打开和直接定位。首帧先显示全部主题，水合后再显示忙碌与外层已缓存的目录。首批列表与摘要都返回后，按当前主题、状态、关键词、定位与分页边界双向检查缺项，若有缺项、状态或尝试轮次冲突则补查一次，以列表复查为准。
- `task-detail.tsx` 在选中且可见时订阅单任务 SSE。详情与日志共用 `useJobStream` 的 `full` 模式，按批保留数据库中尚未清理的全部记录。普通进度仍保留最近 1200 条。排队不建流，`job:retrying` 分隔尝试，最终结果来自 `final`，该标记不计入执行阶段。仅采集任务计算阶段。重连耗尽只显示连接中断，断点继续由 `use-job-stream.ts` 处理。登录挑战过期时重置事件和游标再连接。采集链接与任务所属主题的真实内容页相交。体检保留逐项修复、失败和跳过。研究导入显示本次取文结果的状态分布，沿用候选确认视图的文案，未知记录单列。
- `task-actions.tsx` 复用取消、重试和 `IngestAuthDialog`。重试仅限未取消的失败采集。登录绑定任务、所属主题与挑战事件 ID，过期时关闭表单、重新读取并要求主动选择。

> Settings 弹窗已迁到 `layout/`（两栏式：`settings-dialog` / `settings-nav` / `settings-content` / `settings-categories` / `settings-rows`），见上文 `layout/` 表。设置项走各自服务端接口，服务端配置不写 Zustand，重置布局仅修改本机 UI 偏好；主题切换与侧栏拖拽保留在应用骨架中，不再作为 General 设置项展示。

### `providers.tsx`

`DeviceAppearance` 在启动与系统配色变化时同步根节点。`GlobalJobTracker` 共享任务摘要。全局弹窗包括内容搜索、设置、主题管理和快捷键速查。

客户端 providers：TanStack Query 的 `QueryClientProvider`、主题初始化、内置 `<SubjectsBootstrap />`（按 `?s=` URL > 持久化 > general > 列表第一个兜底对齐 `currentSubject*`；决策抽为纯函数 `lib/subject-bootstrap.ts::decideBootstrapSubject`）。`?s=` 读的是 `useSearchParams()` 的**已提交**路由状态而非 `window.location`，且**只在该参数相对上次处理值真正变化时**才当作深链接覆盖——切换 subject 时 store 先变、导航后到，effect 因 store 变化重跑时 URL 仍是旧页的 `?s=<旧 subject>`，无此守卫会把刚切过去的 store 改回来，表现为侧栏目录与正文各显示一个 subject（2026-09-03 修）。`SubjectsBootstrap` 以命名导出暴露**仅供测试**：`__tests__/subjects-bootstrap.test.tsx` 用 jsdom + testing-library 复现「store 先变、URL 后到、Back 回旧 `?s=`」的完整时序（变异验证：把 `lastAppliedUrlSlug` 固定为 `undefined` 即旧行为，该用例必红）。另一半观感问题——正文等 RSC 往返期间原地保留旧页——由 `app/(app)/loading.tsx` 的骨架屏过渡态覆盖。

**`SubjectsBootstrap` 的 `?s=` 推断只是兜底**：页面路由上「当前 subject」的事实源是 `subjects/page-subject-sync.tsx::PageSubjectSync`。探索首页、阅读页和来源页由服务端解析主题，通过这个无 UI 组件同步到 store 和 cookie。只有阅读页和来源页会**在到达时**以页面自报的 subject 为 key 记「该 subject 上次打开的页」（`useSwitchSubject` 不再在离开时按 store 记账——store 与页面不一致时那会把 A 的页记到 B 名下）。`WikiPageElsewhere`（多 subject 同名的歧义提示）不挂，编辑页不记账。**守卫**：effect 依赖只有页面自报的 `id/slug`，store 当前值在 effect 内 `getState()` 即时读——`useSwitchSubject` 先写 store 再 `router.push`，旧页在 RSC 往返期间仍挂载，若订阅 store 重跑就会用旧页自报值把刚切过去的 store/cookie 改回来，影响目标首页的主题解析（评审 C1，`page-subject-sync.test.tsx` 有回归用例）。这与 `SubjectsBootstrap` 的 `lastAppliedUrlSlug` 守的是同一类窗口：**任何在 store 变化时重跑、又拿「旧页残留信息」写回 store 的 effect 都会重演这个 bug**。取代 2026-06-30 的「离开时记账」。见 `docs/specs/2026-09-03-page-declared-subject.md`。

### Subject ZIP 导入导出

`(app)/subjects/page.tsx` 提供 ZIP 导入入口，`SubjectDialog` 提供导出动作。`subjects/subjects-api.ts` 统一封装请求。归档迁移主题标识、Wiki、原始文件、资产、来源 sidecar 与学习路线，不含阅读进度、会话、证据、高亮、未并入卡片和 git 历史。导入 slug 冲突可换名重试。

### `error-boundary.tsx`

React 错误边界，包裹 `(app)/layout.tsx` 主内容。

## 入口与启动

在 `src/app/(app)/layout.tsx` 通过 `<Shell>...</Shell>` 组装。根 `src/app/layout.tsx` 注入 `<Providers>`。

## 对外接口约定

- 所有可能用到客户端状态或事件的文件顶部 `'use client'`。
- 样式一律走 Tailwind + `cn()`（`@/lib/cn`）合并类名。颜色引用 CSS 变量（`bg-surface`、`text-foreground-secondary` 等），主题切换由 `useUIStore::darkMode` 驱动。
- 与后端通信：**仅使用** `@/lib/api-fetch`（会自动带 cookie / API key header）；客户端组件优先使用 `useApiFetch()` hook 自动注入 `?subjectId`；POST 由调用方在 body 中显式带 `subjectId`，**禁止** 手写 `fetch('/api/...')`。

## 关键依赖

- `@tanstack/react-query` —— 数据 fetching / caching
- `zustand` —— 轻量全局状态（`stores/ui-store`）
- `cmdk` —— 命令面板
- `cytoscape` —— 图可视化
- `@uiw/react-md-editor` + `@uiw/react-markdown-preview` —— 编辑 / 预览
- `lucide-react` —— 图标库

## 扩展指南

- **新增 UI 原语**：放 `ui/`，保持无业务依赖；用 `class-variance-authority` 管变体。
- **新增业务组件**：
  1. 按关注点放到对应目录（找不到就新增一个）；
  2. 优先组合 `ui/*` 原语；
  3. 数据请求用 React Query + `api-fetch`；
  4. 客户端 UI 状态放 `stores/ui-store`（persist 版本以 `UI_STORE_VERSION` 为准，当前 v9）；全局设置、读者背景等服务端数据走对应 API/React Query，不镜像进 Zustand。
- **新增 ContextPanel Tab**：
  1. Context 检查器新增内容时，优先扩展 `context-panel-context-tab.tsx`；
  2. Ask AI 的容器交互放在 `ask-ai-floating-panel.tsx`，对话能力继续复用 `chat/*`；
  3. 全局打开/关闭与位置状态放在 `ui-store.ts`，不要镜像到组件局部状态。

## 测试与质量

现有测试覆盖 Health/Research 状态投影、Subject 启动与页面身份同步、解释卡片并入/删除、高亮覆盖层/工具栏、编辑器及阅读交互。组件测试使用 Vitest + jsdom + Testing Library，Zustand 测试先导入 `@/test/local-storage-shim`；数量以本轮测试报告为准。进一步的视觉验证可用：

- Storybook 或 Playwright component test 覆盖 `ui/*` 原语的变体矩阵。
- Shell 中的拖拽 resize（pointer events + `clampPanelWidth`）边界。
- `use-job-stream` hook 的重连与 `Last-Event-Id` 续播。

## 相关文件清单

```
src/components/
├── providers.tsx
├── error-boundary.tsx
├── ui/           {button, icon-button, input, panel, tag, kbd, separator, tabs, switch, segmented, select, workspace-page, management-browser, filter-input, overlay-portal, motion-disclosure}
├── layout/       {shell, workspace-layout, panel-resizer, header, sidebar, sidebar-article, subject-switcher, context-panel*, ask-ai-floating-panel, settings-dialog, settings-nav, settings-content, settings-categories, settings-rows, settings-forms, settings-appearance, use-reading-preferences, use-workspace-shortcuts, shortcuts-dialog}
├── wiki/         {wiki-reading-view, page-notes-list, editor-tools, editor-state, editor-compare, source-comparison, source-position, use-reading-resize-anchor, reading-connections, reading-footer, reading-position, reading-tracker, reading-updates, reading-visit, page-renderer, page-actions, reading-media, use-reader-popover, article-toc, reading-progress, wiki-link, wiki-page-elsewhere, frontmatter-display, page-skeleton, page-editor, md-editor, tag-link, retitle-notice, selection-ask-button}
├── chat/         {chat-interface, use-chat-draft, chat-toolbar, chat-message, reset-confirmation-state, conversation-switcher, message-list, message-scroll, message-stream-batcher, save-to-wiki-button}
├── search/       {command-palette, search-preview}
├── subjects/     {subject-dialog, import-conflict-dialog, subject-badge, augmentation-field, subjects-api, use-subject-directory, page-subject-sync}
├── tags/         {tags-index-view, tag-review-queue, tag-pages-view, tag-governance-dialog, tag-governance-state}
├── health/       {health-view, finding-browser, finding-row, remediation-ui, research-backlog-section, research-candidates-dialog, postcondition-summary}
├── sources/      {sources-view}
├── history/      {operation-list, operation-diff, revert-button}
├── dashboard/    {continue-reading, recent-pages, reading-art, exploration, explorer, full-map, due-for-review}
├── graph/        {graph-data, graph-navigator, graph-labels, label-placement, force-simulation, use-wiki-graph, mini-graph-view, fullscreen-graph, graph-stylesheet, mastery-layer, mastery-inspector, empty-graph-state}
├── tasks/        {task-center, task-detail, task-actions}
└── shared/       {weftwise-mark, reading-ring, global-job-tracker, jobs-panel, jobs-panel-state, task-status, job-detail-dialog, scrollbar-autohide}
```

## 变更记录 (Changelog)

| 日期 | 变更 |
|------|------|
| 2026-12-22 | 三档体验改进（P0–P2）：新增批注页签与 `page-notes-list`，原题历史自评指纹回退与变体锚点隔离，高亮浮层补换色/AI/解释/复制/删除与键盘操作；信息页签展示掌握度与可点击来源；`quiz-block` 揭晓前回显最近自评、变体经 `renderRichText` 渲染公式；复习卡片默认 3 条可展开，最近更新复用 `reading-ring`；导入冲突改对话框；任务弹层支持首读直达并隔离嵌套链接；侧栏气泡统一、探索行直达；`⌘K` 支持来源与 `>` 指令。spec 见 `docs/specs/2026-12-22-ux-improvements.md` |
| 2026-12-20 | 顶栏复用任务摘要显示初稿进度和可选的首读链接。预览复用 page-renderer 的正文字体和排版。 |
| 2026-12-17 | 更新 `WeftwiseMark` 双带轮廓，保留尺寸、样式及装饰性语义。新增与静态品牌资产的路径一致性测试。 |
| 2026-12-17 | 恢复浏览器历史时仅在匹配到原段落时使用段前距离。进度请求及切换到编辑器仍用原有位置格式。 |
| 2026-12-17 | 解释卡并入确认绑定本次看到的内容。正文已更新但卡片仍在时提醒检查，同卡再次并入或手动删除后撤下提示。 |
| 2026-12-17 | 编辑器预览只解析标题指向的标量别名，解析失败时复用文件头冒号修复。 |
| 2026-12-17 | 问答恢复失败时跨草稿撤下过期坐标，独立保留是否附加当前页。 |
| 2026-12-17 | 图数据标记重复标题，节点检索、邻居、当前预览和证据共用同一判定。 |
| 2026-12-17 | 内容语言提交状态由设置弹窗持有，分类切换和关闭窗口时保留失败选择。 |
| 2026-12-17 | 只为选中任务保留完整事件，日志与详情共用连接。任意事件负载不影响非采集任务展示。研究取文按候选状态统计。 |
| 2026-12-17 | 首批任务摘要和列表有漏项或状态冲突时重读一次，旧失败撤回和重试时同步更新。列表新响应中出现的排队也跟踪至终态，慢速和交错刷新不重复触发同轮提醒，列表读取结束后回收过期标识。接管后再显示忙碌。 |
| 2026-12-17 | 收到待审批操作即绑定会话，失败稿与下一问分别保存，引用满额时撤下旧坐标。 |
| 2026-12-17 | 问答首轮审批在收到会话 ID 后仍可接收本轮回执。选文按位置、身份和正文版本区分。 |
| 2026-12-17 | 切回缓存中的文章也重读进度。首次恢复布局后执行定位和锚点补偿，避免继承上一页的滚动或换栏错误记为读完。版本对比期间暂停曝光证据。 |
| 2026-12-17 | 阅读位置跟随滚动条和本地历史。来源覆盖暂停计时，新标签搜索和解释编辑随文章保留。手机历史切换时关闭旧抽屉。 |
| 2026-12-17 | 区分只读链接提示和交互层。问答进入专注与编辑时只收起一次，窄桌面助手退出时保留原会话和焦点。 |
| 2026-12-17 | 页面移动时保留请求路径上的草稿，合并后独立保存。预览标题与正文同版，CRLF 坐标按控件换行转换。 |
| 2026-12-17 | 解释卡编辑按打开时的基准保存。失联十分钟可手动结束，未收到确认不会重试。 |
| 2026-12-17 | 任务登录已过期时撤下旧表单并清空事件和断点，提示核对新目标。没有新的确认就不再提交。 |
| 2026-12-17 | P6 设置分八类并支持预览、暂存和失败恢复。任务入口改为共享摘要与按需详情，快捷键按平台统一处理。 |
| 2026-12-17 | P5 编辑器、主题选择和列表详情改版。桌面与手机共享查询和权限，模态层出现时底层滚动条自动隐藏。 |
| 2026-12-17 | 桌面工作台 P4。探索首页和图谱更新，搜索可预览并打开独立标签。来源对照支持唯一选文定位、缩放和展开。问答支持停靠、收起及会话、草稿与引用恢复。 |
| 2026-12-17 | 桌面工作台 P3。按阅读入口恢复段落和历史现场，侧栏标出状态与完成数。已读文章支持对比，文末展示相邻路线与关联。 |
| 2026-12-16 | 桌面工作台 P2。更新目录、关联、信息、阅读排版与正文工具。划词、链接和批注支持键盘、错误恢复及主题切换。 |
| 2026-12-16 | 桌面工作台 P1。分离常用布局、临时模式与手机抽屉。持久化升级 v8，保留 v7 记忆页与侧栏宽度。导航与内容工具栏分区，右栏跟随正文身份，来源对照临时让出空间，滚动条随侧栏失活立即撤下。 |
| 2026-12-16 | 来源按屏宽使用对读或抽屉。图谱分开渲染文字，搜索可恢复选中项，顶栏按队列或阶段显示。 |
| 2026-12-16 | 阅读页可主动换题，揭晓参考答案后自评，失败可重试。离开页面取消在途请求。 |
| 2026-12-16 | 阅读页新增先修、背景、应用和建议下一篇，导航在 Markdown 选区之外。 |
| 2026-12-13 | 统一浮层退场、开关和抽屉动效。补充模态层级、手势清理与异步表单隔离。处理快速重入、内层快捷键、链接预览请求取消、选区工具、图谱位置和减少动态效果。 |
| 2026-12-12 | 新增探索视图与跨主题搜索，更新导航、图层和问答交互。阅读用纸签与章节书签，编辑增加保存快捷键。工作台及浮层共用布局和焦点管理。评审后补齐主题切换时的流取消、保存中草稿保护、窄屏滚动与图谱退出。 |
| 2026-12-12 | 在路由表上方提示自定义技能可能覆盖当前文件的模型选择。 |
| 2026-12-12 | 修正取消与登录完成竞争时的提示，并区分模型配置占锁和冲突。 |
| 2026-12-12 | Models 成为独立设置分类。授权操作与路由保存分开。图片和向量任务只读。 |
| 2026-12-02 | Health：Fix 判为 `skipped`（无需更改）的行，修复按钮置灰且不计入批量「修复」数量（`remediation-ui::fixSkipped`，接入 `rowActionDisabled` 与 `actionFindingIds`）。同一快照内再点只会被服务端去重到已完成的 job、不建新任务，按钮可点是假入口。只针对 fix；`failed` 仍可重试，research 的 skipped 不受影响 |
| 2026-12-02 | 正文配图：最大高度降到 `min(24rem,60vh)`，`[!diagram]` 内图片间距收紧并相对分隔线居中（`globals.css`）；vault 资产图只输出 `srcSet="… 2x"`、按像素的一半显示（`lib/markdown-client.ts`，所有 `renderMarkdown` 消费方生效）。示意图入库时已缩到长边 640，所以显示约 320 宽。spec 见 `docs/specs/2026-12-02-figure-trim-whitespace.md` |
| 2026-09-28 | 侧边栏改为保持 `/api/pages` 的学习路线顺序：删去 `visiblePages` 的 `title.localeCompare` 与组名字典序，新增纯函数 `layout/sidebar-order.ts::groupPagesInOrder`；任务面板新增 `reading-path` job 文案（`jobs.activity.readingPath`），完成时沿用「任一 job 完成即失效 `['pages']`」刷新导航树。spec 见 `docs/specs/2026-09-28-reading-path.md` |
| 2026-09-23 | `subject-dialog.tsx` 编辑保存成功后额外 invalidate `['pages']`：改名会在服务端同步 index/log 元页面标题，导航树需立即显示新标题。spec 见 `docs/specs/2026-09-23-subject-rename-meta-titles.md` |
| 2026-09-19 | 阅读页横向溢出归零：`page-actions` 最右侧控件（有来源时是 Sources，否则 Edit）改 `tip-br`——`.tip::after` 气泡透明但计入滚动宽度，居中气泡伸出正文右内边距 6px 让 `main`（`overflow-y:auto` ⇒ `overflow-x` 也是 auto）可横滚；`highlights-layer` 覆盖层宽度改取 `clientWidth`（容器从不合法横滚，照抄 `scrollWidth` 会把瞬时溢出固化成真实盒子，与气泡叠加后各自去掉都不复原）；`page-renderer` prose 加 `break-words` + `[&_pre]:overflow-x-auto`（callout 内 ASCII 图 `pre` 不是直接子元素，`[&>pre]` 命中不到，390 宽溢出 403px）；`explain-card` 头部折叠按钮与引文 span 加 `min-w-0`。四处各有类名断言测试锁住 |
| 2026-09-16 | `health/finding-row.tsx` 新增 finding 类型 `malformed-math` 的图标（`Sigma`）与文案键 `health.finding.malformedMath`（en「Malformed math」/ zh-CN「公式定界符异常」）；行为完全由服务端 plan 驱动（路由到 fix），前端无类型专属逻辑。spec 见 `docs/specs/2026-09-16-math-fence-reflow-and-lint.md` |
| 2026-09-11 | `use-job-stream` 事件白名单删除 `lint:verification:done`：Health 修后不再有 verification lint job，历史该类 job 的这条事件不再展示 |
| 2026-09-11 | `tag-governance-dialog` 遮罩收进设计 token：`z-50` → `z-command`、`bg-black/40` → `bg-overlay/40`（后者跟随主题，前者在暗色下压不出层次），并补 `backdrop-blur-sm` 与淡入/下滑动效，与其余全屏弹窗一致 |
| 2026-09-17 | Health 工具栏「自定义研究」按钮与展开的主题表单删除（`researchComposerOpen` / `topicInput` 状态与四条文案一并删），主动研究迁到采集页 `(app)/_components/ingest-workbench` 的「研究主题」Tab；`research-brief-dialog` 新增 `allowWebSearch` / `confirmError`。`ResearchOrigin` 的 `'manual'` 保留：恢复非 findings 来源的 research run 时仍用它归类错误。spec/plan 见 `docs/{specs,plans}/2026-09-17-ingest-research-topic-entry.md` |
| 2026-09-11 | 全屏弹窗遮罩盖不满视口：新增 `ui/overlay-portal.tsx`，`health-view` 的提示词/候选/登录三个弹窗与 `tags-index-view` 的标签治理弹窗改经 portal 挂 body，`shared/job-detail-dialog` 复用同一 helper（去掉自建 `createPortal`）。根因是 `WorkspacePage` 的 `space-y-7` 把 `margin-top: 28px` 落到了 out-of-flow 的遮罩上（**不是 z-index**：遮罩 z=50 本就压住 header 的 20，实测 y=40 处命中的就是遮罩），顶部漏出 28px 正好露出页头上半截 |
| 2026-09-11 | `health-view` 逐条研究：手动点开提示词弹窗生成完成后，同步写 `briefStates`（空 brief 记 `failed`），取消弹窗后行内入口显示「查看提示词」而非「研究主题」。原先只有批量入口更新 `briefStates`，手动生成的 brief 虽已进 sessionStorage 却在行上不可见。测试 `health/__tests__/health-view-brief.test.tsx`（首个挂载整个 `HealthView` 的 jsdom 测试）|
| 2026-09-07 | 主题研究提示词弹窗：新增 `health/research-brief-dialog.tsx`；`health-view` 三处主动入口改弹窗、批量研究改后台生成 brief + 行内「查看提示词」（sessionStorage 恢复）、候选弹窗新增取文确认/重取/登录后重取/开始采集；`finding-row` 新增 `briefState` / `onOpenBrief`；`ingest-auth-dialog` 新增 `onSubmit` 自定义提交；`chat/pending-action-card` 研究卡内嵌可编辑简报 + 联网勾选，`onApprove` 带 override。spec/plan 见 `docs/{specs,plans}/2026-09-07-research-brief-dialog.md` |
| 2026-09-04 | 并入正文后卡片消失 + 阅读位置不动：`explain-card` 去掉 merged 徽标与只读分支、确认文案改为明示删卡；`wiki-reading-view` 并入前记下锚点块在滚动容器里的视口偏移，删卡与 RSC 刷新都落地后拉回原位（新 `lib/scroll-anchor.ts`：`computeScrollCorrection` / `findScrollContainer` / `restoreViewportTop`，`behavior:'instant'` 绕开全局 smooth）。补偿有 2s / 2 次上限，且**必须沿占位符向前找块**——同块多张卡片的占位符相邻堆叠，只看 `previousElementSibling` 会静默失效。spec/plan 见 `docs/{specs,plans}/2026-09-04-explain-card-merge-cleanup.md` |
| 2026-09-04 | 高亮上色从 CSS Custom Highlight API 改为**几何覆盖层**：新增 `lib/highlight-geometry.ts`（按垂直重叠聚类成行 → 等高色带 → 容器坐标 → 命中）；`highlights-layer` 重写为直接管理覆盖层子节点，`globals.css` 删 8 条 `::highlight(wh-*)` 换 `[data-highlight-band]` 四色 + `mix-blend-mode: darken/lighten`（色带在文字**上方**，逐通道取极值故文字颜色完全不参与混合——放下方会被代码块/行内 code 的背景挡住，半透明或 multiply/screen 会染色或压对比度）；`selection-text` 新增 `visibleTextOf`并让 `textOffsetInBlock` 跳过 `.katex-mathml`，`highlight-range` 与 `use-text-selection` 同步切到可见文本投影。起因：`::highlight()` 只涂文本字形盒子，KaTeX 用空元素加 margin 撑符号间距，公式混排时高亮碎成小色块。spec/plan 见 `docs/{specs,plans}/2026-09-04-highlight-overlay.md` |
| 2026-09-04 | 选中文本四色高亮：`wiki/{highlight-swatches,highlight-edit-popover,highlights-layer}.tsx` + `hooks/use-highlights.ts`（三个写操作乐观更新，失败回滚）；`use-text-selection` 增 `singleBlock`/`rangeText`/`occurrence`（块内坐标按 trim 后文本算，与服务端 trim 对齐）；`explain-card-anchor.ts` 改名 `block-anchor-resolve.ts`、函数改名 `resolveBlockStart`（卡片与高亮共用一份定块逻辑）。spec/plan 见 `docs/{specs,plans}/2026-09-04-text-highlight.md` |
| 2026-09-03 | `wiki/explain-card.tsx` 删除补 armed 两步确认：原实现一点垃圾桶即 `DELETE`（物理删卡片 + 图片资产，无撤销），与 plan「确认后 DELETE」不符。改为与同卡「并入正文」同款内联 armed（点一次变 danger 底显示「确认删除？」、`onBlur` 复位、再点才删），不引入模态。测试 `wiki/__tests__/explain-card-delete.test.tsx`；偏差记录 D-P2-6 |
| 2026-09-03 | `wiki/explain-card.tsx` 展开/收起加过渡：正文包一层 `grid` 容器做 `grid-template-rows: 0fr ↔ 1fr`（正文高度由内容决定，`height:auto` 无法 transition，也不想为此测 DOM），箭头统一用 ChevronDown + `-rotate-90`。代价是收起后正文**留在 DOM**（卸载了就没有可收缩的内容），故收起时 `aria-hidden` + `inert` 同时摘出读屏与 Tab 序列；初始即收起的卡片仍懒渲染，展开过一次后常驻。`prefers-reduced-motion` 由 `globals.css` 的全局规则兜住，组件不重复处理。测试见 `wiki/__tests__/explain-card.test.tsx` |
| 2026-09-12 | 处置目标键（`action + target`）的分隔符收敛成单一真实源 `remediation-ui::targetKey` / `targetKeyAction`，并把裸 NUL 字节改写成 `\0` 转义。原先 `health-view` 自带一份 `targetKey` **用空格拼**，而同文件的 `workflowBusyActions` **按 NUL 拆**——拆不出 action，「POST 已发出、active-jobs 未回」这段提交窗口的活动文案与按钮 loading 一直哑着（禁用判定不受影响，它走 `coveredFindingIds`）。分隔符是不可见字符，两份定义漂移没有任何编译期或视觉信号；裸字节还让 git 把这两个文件当二进制（diff 显示 `Bin`、`grep` 要加 `-a`），评审 diff 得靠 `git diff --text` 才导得出来 |
| 2026-09-12 | Health 行的「研究主题」在**研究仍在跑的窗口内**重新可点，同一主题会被重复研究/采集：`JOB_TYPE_BY_ACTION` 把动作映射到唯一同名 job type，而一次研究处置横跨三段 job——检索 `research`、取文 `research-import` coordinator、采集 `ingest`（不勾联网建 prompt ingest job，勾联网在候选确认后建多源 ingest job），后两段在途时 `coveredFindingIds` / `findFindingJob` 双双落空，按钮禁不掉、行内 Stop 也拿不到 jobId；取文窗口尤其久（逐篇联网抓取解析），`POST /api/research` 又没有去重，再点一次就是凭空多一个 run。改为 `JOB_TYPES_BY_ACTION`（research → `['research', 'research-import', 'ingest']`，判据仍是 `context.action`），服务端配套让这些后续 job 继承发起 research job 的 `remediationContext`。同时修掉 `cancelHealthAction` 的 cancelling 残留：研究三段 job 都不占 SSE 观察头，`settleActionJob` 永远不会为它们清标记，Stop 完再发起新任务会渲染出 loading+disabled 的 Stop（既停不掉也没法操作）——**没有观察头的目标**改为在 active jobs 落地后自清。`recoverableFromActiveJob`（工具栏批量态/SSE 观察头）**刻意不动**：它是批量语义，逐条研究不该把整批按钮拖成忙。spec 见 `docs/specs/2026-09-12-research-row-gating.md` |
| 2026-09-02 | 定期维护（成熟度阶梯 + sweep）整体退役：`page_maturity` 启动期 DROP、maintenance settings key 清理、sweep/成熟度回写/邻居唤醒全链删除；re-enrich 手动/对话触发保留。spec/plan 见 `docs/{specs,plans}/2026-09-02-maintenance-retirement.md` |
| 2026-09-01 | P3 reshape 退役：删除 `lens-feedback.tsx` / `layout/cognitive-lens-onboarding.tsx`；`page-actions` 只剩 Edit/Sources；`selection-ask-button` 选区信箱收窄 canonical-only；Settings「认知透镜」面板改为「读者画像」（`reader-profile`，仅 backgroundSummary）。见 `docs/plans/2026-09-01-reshape-retirement-p3.md` |
| 2026-09-01 | P2 深入解释卡片前端：`selection-ask-button` 扩为 Ask AI/深入解释双动作（reshape 视图不给后者）；新增 `wiki/explain-card.tsx`（流式/编辑/收起/删除/armed 两步并入）与 `wiki/explain-cards-layer.tsx`（按 `data-md-block-*` 三级锚点匹配 portal 到块下方，失配降级页尾未锚定区）；`hooks/use-explain-cards.ts`（列表 + SSE 生成 + 例图有界轮询）；SSE parser 抽 `lib/sse-parser.ts` 单一实现（chat 同步改引） |
| 2026-08-03 | Ask AI 两处优化：① **右缘 tooltip 不再被面板裁掉** —— `globals.css` 新增 `tip-br`（下方 + 按钮右缘对齐），保存按钮两个分支换用它。裁剪来自面板 `<section>` 的 `overflow:hidden`，**与 `z-index` 无关**（`overflow` 裁剪对后代无条件生效，提高层级不会有任何变化）；`tip-l` 虽已存在但垂直居中向左弹出会盖住旁边的删除/新建按钮，这条只有 3 个按钮的工具条横向本就局促。新增变体**必须同时覆盖 `:hover` 的 `transform`**——共享 hover 规则会把它改回 `translateX(-50%)`，漏掉这条气泡横向偏出半个宽度（`tip-l` 一直是这么处理的）。真实验收（Chrome，面板宽 440）：气泡右缘 849 vs 面板右缘 860 → 在内 11px；同一按钮若仍用居中 `tip-b` 则右缘 882.3 → **越界 22.3px**，正是原截图被切掉的那一截；「新建对话」(−37px)、「清除」(−22px) 居中仍在面板内故保持 `tip-b`。② **回答的来源区展示联网网页**：`MessageCitations` 同区渲染两类来源、`chat-message` 拆分混存数组、`save-to-wiki-button` 透传 `webCitations`。spec/plan 见 `docs/{specs,plans}/2026-08-03-ask-ai-web-sources-and-tooltip.md` |
| 2026-08-03 | `subject-dialog.tsx` 危险区**无条件**渲染删除按钮：`canDelete = !isActive && slug !== 'general'` 整条删除，连同 `subjects.dialog.generalProtected` / `activeProtected` 两个 i18n key。`!isActive` 必须一起放宽——最后剩下的 project 必然是 active，留着它「删到零」在结构上不可达，而服务端从来没有这条守卫（它是 cookie + Zustand 的客户端概念）。`deleteSubject` 返回值从 `void` 改为 `{ subjectId, replacement? }`；`onSuccess` 先把 `replacement` 乐观写进 `['subjects']`（同 `CreateSubjectBody` 的理由：后台 refetch 未回来前 `SubjectsBootstrap` 会把切换目标当悬空选择重置掉），再在删的是 active 时 `switchSubject(..., { navigateTo: '/' })`。**已知**：删 active project 时一个已在途的 `/api/pages?subjectId=<旧 id>` 会拿到一次 404（切换完成后即恢复正常），属于删除 active 目标的固有竞态。spec/plan 见 `docs/{specs,plans}/2026-08-03-deletable-general-project.md` |
| 2026-07-28 | 阅读页控制台三条报错清零：① hover peek 抽成 `wiki-link-peek.tsx` 并改为**纯行内元素**——正文 wikilink 一定处在 `<p>`（callout 内同理）里，原来的 `<div>`/`<p>` 卡片让浏览器就地截断段落，React 连报 `<p> cannot contain a nested <p>/<div>` + hydration 失败；② `graph-stylesheet.ts` 删掉 `node:hover`——cytoscape 无此伪类，整条规则被判非法**整体丢弃**，连同一行的 `.labelled` 一起失效，`use-wiki-graph` 的 mouseover 加了 class 也点不亮标签（hover 本就由 class 承载）；③ 根 `layout.tsx` 补 `data-scroll-behavior="smooth"` 消掉 Next 15 平滑滚动警告 |
| 2026-07-28 | Job 详情弹窗日志行图标统一 + 标题补 i18n：`tool-activity-icon.tsx` 抽出按图标键渲染的 `SemanticIcon`（`ToolActivityIcon` 降为薄封装），`job-detail-dialog.tsx` 的 default 行不再退化成 `h-1.5` 实心小圆点而是渲染 `line.icon` 的阶段图标——「一半圆点一半图标」的割裂感来自这一个分支，其余三个语气分支一直是图标；同一文件的 `jobActivityTitle(events)` 返回的是 message key，**必须过 `t()`**（`progress-toast` 一直是对的，只有弹窗漏了，实测上屏的就是 `jobs.activity.ingest` 原文）。已全量核对所有返回 `MessageKey` 的函数，无其他漏 `t()` 的渲染点 |
| 2026-07-30 | Health **逐条处置互不阻塞**：`finding-row` 的禁用条件原本读全局 `busyActions.has(item.type)`，点一条 Tidy 会让**所有**同类行 + 工具栏一起变灰（7-27 只修了跨类型，同类跨 finding 这一半留在原地）。服务端从来不需要这个限制——不同 finding 不同 context → 独立 job，worker 串行排队。根因是客户端三个追踪结构全按 action 类型开槽（`createActionGate` / `actingFindingByAction` / `actionJobMetaRef`），其中 `actingFindingByAction: Partial<Record<action, string>>` 的**类型本身**就规定了「一个 action 只能有一个进行中的 finding」。改法：gate 键下沉到 `action + target`；禁用与 Stop 改由服务端 active jobs 派生（`coveredFindingIds` / `findFindingJob`，刷新天然不丢）；`selectRecoverableHealthJobs` 对**每个** workflow 保留全部在途 job（原先非 research 只留最新一个，其余永远观察不到、Stop 也拿不到 jobId）；四条 SSE 流统一遵守切换前 `reset()`。真实验收：同一份 game-development 数据在 main（:3001）与本分支（:3002）A/B——main 点第一行后第二行禁用、只建 1 个 job；本分支两行各建独立 job（`findingIds` 不同）、行内 Stop 只取消自己那一个、刷新后在途行正确恢复为 Stop；3 个验证 job `started_at` 全为 NULL（零 LLM、零 vault 写入）。spec/plan 见 `docs/{specs,plans}/2026-07-30-health-row-actions-unblock.md` |
| 2026-07-27 | Health 批量动作范围跟随类型筛选：`actionFindingIds` 增加**必传**的 findings 范围参数（刻意无默认值——「忘记传＝悄悄退回全量」正是这次要修的漂移），`health-view` 传 `visibleFindings`，筛成某类型后另两个按钮归零禁用而非仍显示各类之和；同时不再把本地已删除来源的 orphan-source 计入批量 |
| 2026-07-27 | 批量研究拆分为单主题 job：`health-view.tsx` 的 research 状态机从「一次一个 job」改为整批——`researchQueueRef` 逐个 SSE 观察（**advance 前调 `reset()`**，否则残留终态让整批瞬间误判完成）、Stop 并发取消 head + 队列、刷新恢复全部在途 job；remediation 来源不再自动弹候选窗（改由 `finding-row` 的 `Review candidates` 行内入口按 `plan.runId` 取数），手动/backlog 主题无对应行故保留自动弹窗；`remediation-ui.ts` 的 `selectRecoverableHealthJobs` 返回值改为**每 workflow 一个数组**（research 可多个，其余长度 1）并对 active/plan 双来源去重，新增纯函数 `remediationButtonDisabled` 让整理/修复/研究互不阻塞。spec/plan 见 `docs/{specs,plans}/2026-07-27-research-batch-per-topic-jobs.md` |
| 2026-07-27 | 新增 `dashboard/due-for-review.tsx`（`dueAt` 的第一个消费者：React Query `['mastery-due', subjectId]` 拉 `?due=1`，**空/失败整体不渲染**保住零证据零回归）——放 Dashboard 是因为它是唯一能让提醒**被动**进入视野的位置，Graph 图层是主动审计动作（用完即走）、阅读页状态行只有打开那页才看得到；`wiki/use-page-read-beacon.ts` 的 `reachedBottom` 拆为粘性 `scrolledToBottom` + 非粘性 `fitsInViewport`，且**每个 tick 重新观测**（不可滚动容器的 progress 恒为 100，图片/mermaid 布局完成前的首帧会被永久判为读完）。spec/plan 见 `docs/{specs,plans}/2026-07-27-mastery-model-tuning.md` |
| 2026-07-26 | Graph 掌握度图层：`use-wiki-graph` 新增 `mode` 状态与 `setMode`（切到 mastery 时额外 fetch `/api/mastery`，`cy.batch` 写 data + `cy.style` 换样式，取数失败回落结构模式），tap handler 读 `modeRef.current`（注册在 `[]` effect 里，读 state 会把挂载时的 mode 永久钉死——该文件已因同类闭包问题留过注释）；退出全屏重置回 `structure`（切换入口只在全屏顶栏，跨全屏持久化会让 mini-graph 困在无法切回的配色里）；`fullscreen-graph` 加模式切换、四态分布 stats、四行图例与证据面板。spec/plan 见 `docs/{specs,plans}/2026-07-26-known-concept-map-surfaces.md` |
| 2026-07-26 | 正文首个交互块：新增 `quiz-block.tsx` 与 `use-page-read-beacon.ts`；`page-renderer.tsx` 新增 `interactive?` **透传** prop（**自身不构造**——否则 `editor-preview` 立刻长出判分按钮），`wiki-reading-view.tsx` 是全应用唯一构造方；`lens-feedback.tsx` 改为仅在展示重塑版时渲染并带 `viewedSource` 归因，反馈改走 `/api/evidence`；`hooks/use-profile.ts::useSendSignal` 退役，新增 `hooks/use-evidence.ts::useAppendEvidence`（**刻意不碰 react-query**——QuizBlock 出现在全部六个渲染路径里，在 hook 里 `useQueryClient()` 会让正文渲染硬依赖 Provider）。spec/plan 见 `docs/{specs,plans}/2026-07-26-mastery-evidence-model.md` |
| 2026-07-21 | failed URL 授权任务改为显式决策：全局任务追踪器仍恢复未取消的结构化 auth-required Ingest，但不再自动弹出授权框；任务行提供 KeyRound“授权后重试”和 CircleX“取消任务”，取消复用通用 cancel API 持久化 `cancelled=true`、清检查点并触发 Research provenance 对账，刷新后不再恢复。spec/plan 见 `docs/{specs,plans}/2026-07-21-failed-url-auth-explicit-choice.md` |
| 2026-07-20 | URL 登录态恢复改为全局自动提示：`GlobalJobTracker` 同时恢复 active 与结构化 auth-required failed Ingest，`JobsPanel` 按持久化 challenge event ID 去重排队并自动打开授权框，关闭后可用 KeyRound 手动重开；请求携带 job 自身 Subject，Research 授权成功快照同步回 Health 并恢复 importing 轮询。spec/plan 见 docs/{specs,plans}/2026-07-20-url-auth-auto-recovery-research.md |
| 2026-07-20 | URL Source 增加“实时网页 / 阅读模式”共享 Tabs：目标站拒绝 iframe 时可原地阅读 ingest 已清洗的 Markdown；两个 Source 入口复用同一组件，打开原网页继续保留 |
| 2026-07-20 | Health「整理/修复/研究」三个处置按钮支持手动停止：运行态原位切换 Square + Stop，pending/running 与刷新恢复 job 复用通用 cancel API；请求失败可见且可重试，成功等待 `job:cancelled` SSE 清理，不把主动取消 Research 误报为普通失败。spec/plan 见 `docs/{specs,plans}/2026-07-20-health-actions-manual-cancel.md` |
| 2026-07-20 | Ingest URL 登录态恢复：`use-job-stream` 注册 `ingest:auth-required`；工作台把无 checkpoint 的认证失败 job 纳入刷新恢复，失败主操作切为 Sign in；新增 `ingest-auth-dialog`，打开精确 origin 登录页并提交默认遮蔽的 Cookie/可选 Authorization，成功后复用同一 job SSE。spec/plan 见 docs/{specs,plans}/2026-07-20-url-authenticated-ingest.md |
| 2026-07-20 | URL Source 预览改为直接加载原网页：左侧 Sources 列表展示已持久化的网页标题+描述；source 独立页与 Wiki Sources 分栏复用远程 sandbox iframe，显示 Web/Open original，默认禁用脚本且永不开放同源权限；上传 HTML 继续走本地 raw+CSP 预览 |
| 2026-07-20 | Settings Maintenance 状态行新增到期页面预览：`Pages due now` 计数 >0 时显示 View/Hide 切换，展开行 footer 懒加载 `GET /api/maintenance/due-pages`（React Query `['maintenance-due-pages']`，10s stale）渲染有界列表——标题（孤儿行回退 slug）+ 项目名 + 相对到期时间，条目 Link 到 `/wiki/<slug>?s=` 并关闭弹窗，超上限提示剩余条数。spec/plan 见 `docs/{specs,plans}/2026-07-20-maintenance-due-pages-preview.md` |
| 2026-07-20 | `MultiSelectRow`（Maintenance scope 项目选择器）重做：面板从行内 footer 展开改为 portal + fixed 悬浮层（卡片 overflow-hidden/内容区滚动下不被裁切），锚定触发按钮右缘、滚动跟随、底部空间不足自动向上翻转；摘要单选时直接显示项目名；sr-only checkbox + 自定义勾选标记，All 行带半选态与 n/m 计数；最后一个选中项仅弱化勾选标记不再整行置灰；点外/Escape 关闭且 Escape 截停冒泡不误关 Settings 弹窗 |
| 2026-07-20 | Wiki 图谱布局间距自适应：`graph-layout.ts` 的固定 `LAYOUT_COMPACT` 改为 `computeLayoutPreset(nodeCount, edgeCount)`，按结点数（40→120）或平均度（6→16）线性加大理想边长/斥力并降低重力（封顶 130/11000/0.18），高密度小图与大图不再挤在聚合根附近；小而稀疏的图参数不变 |
| 2026-07-20 | 设置界面卡片分组重构：section 改「小标签 + 组描述 + 边框卡片 divide-y」修正标题层级；General 界面/内容语言合并单卡；保存指示器移到行标签旁不再在控件侧占位；控件宽度规范化（text w-56 / select min-w-36）、textarea 全宽；Usage 筛选收敛为工具栏 + 表格卡片；删「提供方」静态行并入 API key 描述。spec/plan 见 `docs/{specs,plans}/2026-07-20-settings-ui-redesign.md` |
| 2026-07-20 | 全站正常操作主色从纬线朱切换为经线靛：主按钮、开关、选中态、焦点环、进度与图谱激活态统一使用 warp；纬线朱仅保留品牌识别，danger 红色独占删除、失败与错误语义 |
| 2026-07-20 | 阅读页按 Subject + slug 记忆原文/重塑展示偏好；Mermaid Diagram 增加可缩放全屏预览；Settings Usage 增加项目筛选并明确历史未归因用量仅计入全部项目 |
| 2026-07-20 | 阅读页正文图片选择器从无效的直接子节点匹配改为真实 Markdown 后代匹配；图片保持原比例居中，并限制最大正文宽度与可视高度，避免大图打断阅读 |
| 2026-07-18 | Ask AI、Tasks 摘要与任务详情日志统一使用 `ToolActivityIcon` 的 Lucide 语义图标；正文 callout 按类型注入 `CalloutIcon`，历史 Markdown 的标题 emoji 在渲染期清理，普通正文 emoji 不受影响 |
| 2026-07-17 | Ask AI 桌面工作面支持右/下/右下受控 resize 与键盘微调；会话选择、New/Clear/Save 合并为稳定功能区；流式 delta 按动画帧合并，消息仅在贴底时跟随并按行 memo，修复滚动争用与表格高频重排 |
| 2026-07-17 | Ask AI 外部触发新增代次边界，每次打开进入新空白会话；双击点直接作为候选左上角，Header 等无锚点入口首次居中、其后复用末位置；用户消息引用在发送与历史恢复后显示单个“页面标题 · 章节/短摘要”胶囊，不展开完整选中文字 |
| 2026-07-17 | 标志 v2 小尺寸优化：`shared/weftwise-mark.tsx` 织纹改「三经 + 正弦波纬」（幅 6/周期 20/笔画 3.6，穿 1 压 2 穿 3）——直纬在 16-24px 读作四竖一横，波形自身即传达编织；favicon/apple-icon/OG/docs/brand SVG 同步重生成 |
| 2026-07-17 | Chat 删除 Wiki 重置与 yes/no 正则；普通消息统一交给 `/api/query` 结构化分类，重置确认通过专用 SSE + 纯状态机接线，仅 pending + confirm 执行现有 `/api/reset` |
| 2026-07-17 | 全站主题色切换 weftwise：`wiki-link.tsx` 正文 wikilink 改挂新 `link` 色族（warp 经线靛，hover 加深）；`page-renderer.tsx` callout-quiz 边框与图标改 `--brand-warp`；`mermaid-theme.ts` secondary 家族 violet → warp、暗色底对齐新暗面；tailwind 新增 `link` 色族映射；mermaid 测试基准色同步。plan 见 docs/plans/2026-07-17-brand-theme-colors.md |
| 2026-07-17 | Ask AI 选区信箱贯通 canonical/reshape 与顶层块 offset；配图审批卡展示视觉请求详情，`image-insert` 任务显示 Illustrating，成功终态全局刷新阅读页 |
| 2026-07-17 | Chat 发问新增 `userQuestion` 原始输入，与包含 Passage 的 `question` 分离，避免选区正文干扰服务端 LLM 意图分类 |
| 2026-07-17 | 品牌落地 weftwise（织识）：新增 `shared/weftwise-mark.tsx`（织纹标志，走 `--brand-warp`/`--brand-weft` token 自动亮暗）；Header 换 weftwise lockup（Space Grotesk wordmark + 「织识」lg 起显示），替换旧网络图形与旧品牌名；Settings About 两处文案改 `weftwise 织识`。plan 见 docs/plans/2026-07-17-brand-weftwise.md |
| 2026-07-16 | Wiki 阅读页面包屑安全解码中文 slug，并将 Edit / Sources / Reshape 收敛为带 tooltip 的纯图标按钮 |
| 2026-07-17 | Wiki 正文增加自适应固定目录：宽内容区常驻右侧章节轨道，窄内容区使用粘性入口；普通阅读与 Sources 分栏共享当前章节跟踪和稳定标题锚点 |
| 2026-07-17 | 阅读页 Reshape 状态扩为 loading/refreshing/ready：保存版可随时查看，Refresh 保留旧内容直至原子替换，生成与刷新均可 Cancel |
| 2026-07-17 | 阅读页消费 Lens `stale` 协议：canonical 或画像变化后，旧保存版继续可读并在原状态行显示 `Update available`，不增加卡片或弹窗 |
| 2026-07-17 | 阅读页进入时静默 GET Lens 保存版：命中 saved 立即默认展示，未命中保持 canonical/idle 且不自动触发生成；页面或 Subject 切换会中止旧读取防止串显 |
| 2026-07-16 | Tasks 面板恢复 queued 快速终态：pending 行仍不提前占用 SSE；若下一次 active 轮询发现任务已离开 pending/running，则转入 SSE 回放并保留 completed/failed 终态与错误详情，不再静默消失 |
| 2026-07-16 | Ask AI 从 Context 固定侧栏迁为召唤式工作面：桌面正文空白双击/Header/⌘J 打开 fixed 悬浮面板并支持安全区拖动；正文选区以末端锚点携带引用；移动端退化为 Bottom Sheet 并支持下滑关闭；Context 面板收敛为纯页面检查器。 |
| 2026-07-16 | Health、Tags 与 History 统一为 1080px 知识运维工作区：新增 `workspace-page` 页头/指标带/sticky 工具栏/状态原语；Health 与 Tags 收敛列表边界和状态层级；History 将主从浏览收进标准页面框架并默认选中最新记录，移动端保持行内详情 |
| 2026-07-16 | Settings 一级入口由 8 项精简为 General / Personalization / Automation / Usage 四组，原模块改为组内 section；About 移到导航底部；弹窗与设置行增加移动端横向导航和上下布局 |
| 2026-07-16 | Tags Review 升级为解释型清理队列：显示动态待处理数，分开呈现格式变体/非重复单次标签/未标记页面；格式变体可直接打开预填 Merge 的既有治理弹窗，Review 搜索覆盖三个分区，All 目录保持原有排序 |
| 2026-07-16 | Tags Review 接入服务端治理审批：列表行省略号打开 Rename/Merge/Delete 表单，创建预览后在主工作区展示可恢复的 PendingActionCard；批准终态刷新 pages/history/search/graph，重复工作台审批由服务端 action 恢复 |
| 2026-07-16 | Tags 升级为标签工作台：默认列表取代词云，增加覆盖率/单次标签/格式变体统计、标签与关联页面搜索、三种排序和 Review 视图；详情页支持相关标签组合筛选、AND/OR、页面摘要/时间/其他标签，并将所有筛选状态写入 URL |
| 2026-07-16 | 重设计 Mermaid 图表：新增浅/深色 `base` 主题、紧凑节点/曲线参数、主节点与边标签层级；主题切换自动重绘；Diagram callout 改为无灰底的上下分隔图解区并压低图注层级 |
| 2026-07-16 | 整体布局与阅读体验优化：移动导航默认关闭；桌面侧栏/上下文面板改为 264/400px；首页统计与最近页面去卡片化；阅读页收窄至 780px、合并重复 H1、压缩元数据、增加滚动进度并修复窄屏工具提示导致的横向溢出 |
| 2026-07-16 | 全局任务启动事件携带真实 type/label/queueStatus：顶部 Ingest 胶囊与 dashboard hero 只响应 ingest；re-enrich/research/save-to-wiki 进入 Tasks 面板且先显示 Queued，不再伪装成 ingest 后跳空工作台 |
| 2026-07-16 | Chat 显示 `/api/query` 的 SSE error 终态，模型超时、工具失败或 workflow 预览失败不再留下空白 assistant/loading 假象 |
| 2026-07-16 | Maintenance 新增项目范围多选：支持 `All projects` 或若干 Subject，复用 `['subjects']` 缓存并即时保存；范围变化后刷新到期页统计；`settings-rows` 新增带 All 语义的 `MultiSelectRow` |
| 2026-07-15 | 聚合任务面板新增一键清理 completed/failed 任务；父面板汇总行级 SSE 终态，折叠后按处理中、全部成功或包含失败显示对应图标 |
| 2026-07-28 | Health 列表现在会显示 Fix/Tidy 判为 `skipped`（未触达）的 finding —— 前端零改动，`finding-row` 既有 skipped 徽章与 `remediation-ui` 统计直接生效；变更全在服务端 `remediation-status` 投影 |
| 2026-07-15 | Health Fix/Tidy/Research 终态改为直接刷新服务端快照投影：Tidy/Fix 完成任务内验证、Research provenance 到达验证终态后移除关联 finding，真实 fixed/failed/skipped 结果保留在近期摘要；手动 Run check 才触发 discovery |
| 2026-07-15 | Health 自动复检改为 verification：Fix/Curate 终态携带 baseline/remediation ID，刷新恢复与 lint rerun queue 均保留该上下文；手动 Run check 仍为 discovery，避免零写 Curate 后同一 vault 的 findings 随模型漂移增长 |
| 2026-07-15 | Health 修复结果纠偏：完成提示改按 `perFindingOutcomes` 统计 fixed/failed/skipped，不再展示或解释 `writes`；明确后续全库检查可能发现新问题，不再把写入次数误报为修复数量 |
| 2026-07-15 | Health 工作台视觉重构：范围与重跑收敛到页头，新增无卡片摘要带、sticky 类型筛选/批量动作工具栏；finding 改为紧凑摘要行与可展开详情，内部审批枚举改为用户态状态文案，Research backlog 同步统一列表层级 |
| 2026-07-14 | 页面身份迁移 Phase 3D：PendingAction 卡片区分页面 move 并提示旧 slug alias 兼容；tool activity 仅展示 `slug → newSlug`，不暴露 sidecar 内容 |
| 2026-07-14 | Workflow 控制 Phase 3C：PendingAction 卡片区分 workflow start/cancel/research 二次审批；tool activity 使用 Planning/Checking 语义并只展示 slug/topic/jobId；cancel 批准不派发 job-started |
| 2026-07-14 | History 工具 Phase 3B：Chat PendingAction 卡片区分 History 回滚提案；批准后沿用 page-change 缓存失效，刷新 pages/search/graph/history |
| 2026-07-14 | 跨 Subject 只读 Phase 3A：Ask AI 引用列表显示 `subject:slug` 并通过 `?s=` 跳到精确 Subject；旧无 subjectSlug 引用保持原路径 |
| 2026-07-14 | Query Save-to-Wiki Phase 2D：保存按钮保留既有显式用户动作与 job 追踪，删除未被消费的 `onSaved(normalizeSlug(title))` 提前回调，避免同名页采用数字后缀时向客户端传播错误 slug |
| 2026-07-14 | Research 批准溯源 Phase 2C：候选弹窗改用持久化 `ResearchRunView` 与 candidate ID，批准 body 无 URL；普通关闭/显式忽略分离；Health 从 job `runId` 恢复 run、稳定幂等批准、轮询导入/验证并在终态失效 pages/lint/active jobs，subject/scope 切换清理旧 view 与 key |
| 2026-07-12 | Health 修复闭环 Phase 2A：UI 改为服务端 plan 驱动，稳定 ID 批量动作与统一 remediation API；All Subjects 只读、orphan-source 删除二次确认不变；补 active jobs 刷新恢复、hydration 安全门、subject/generation 隔离及终态 lint 闭环 |
| 2026-07-12 | Phase 1C：Health 展示 Fix / Curate 后置校验三态；`use-job-stream` 注册四个 verify 事件；新增 `postcondition-summary` 纯函数与测试，Fix 自动 lint 刷新行为不变 |
| 2026-07-11 | Wiki 审批闭环 Phase 1B：Chat 接入 pending-action SSE、会话刷新恢复、批准/拒绝 API 与可访问 diff 卡片；actionId upsert 防重，reset 口头确认状态与 Wiki 审批状态彻底分离 |
| 2026-04-22 | 初始化；对应最近一次 `refactor(ui): 统一设计系统与上下文面板` 后的结构 |
| 2026-04-25 | Subject：SubjectSwitcher (⌘O) / wiki-page-elsewhere / 各客户端组件接入 subjectId / wiki-link 缓存 key 加 subject |
| 2026-04-26 | wikiLanguage：`settings-dialog.tsx` 新增 "Wiki language" 行（React Query GET/PUT `/api/settings`，不写 Zustand）|
| 2026-04-27 | settings-dialog 新增 "Agents" section（5 个 agent runtime 配置控件：max steps / token budget / parallel sub-agents / MCP lifecycle / LLM selection mode）|
| 2026-06-22 | 新增 `history/` 目录（operation-list/operation-diff/revert-button 职责）；供 ⑥ 版本历史/diff |
| 2026-06-22 | 新增 `chat/conversation-switcher.tsx`；`chat-interface` 接入会话载入/保存/切换；`context-panel-chat-tab` 嵌入 switcher；供 ⑦ 对话持久化 + 多轮记忆 |
| 2026-06-22 | `layout/settings-rows.tsx` 加 `TextSettingRow`（password/允许空）；`settings-content.tsx` 加 "Web search" section（provider/apiKey/maxResults，走 /api/settings 不写 Zustand）；供 ⑨ verifier 联网核查搜索后端配置 |
| 2026-06-23 | Settings 弹窗改两栏式：新增 `settings-categories.ts`（5 类元数据单源）+ `settings-nav.tsx`（左导航）；`settings-dialog` 加宽 `max-w-3xl`+固定高度+`active` 分类 state；`settings-content` 拆为 5 个 panel 按分类切换；行级原语与 `/api/settings` 数据流不变；spec 见 docs/superpowers/specs/2026-06-23-settings-two-column-layout-design.md |
| 2026-06-23 | 删除 `wiki/{merge,split}-{button,dialog}.tsx`（4 个文件）；`frontmatter-display` 不再渲染 Merge/Split 按钮；新增 `health/health-view.tsx` 的 "Tidy structure" 入口（`POST /api/curate` + `useJobStream` 追踪 `curate:*`）；spec/plan 见 docs/superpowers/{specs,plans}/2026-06-23-agent-driven-page-curation* |
| 2026-06-24 | 在线 Markdown 编辑器重做：`page-editor` 改全高 flex + 拉 titleSlugMap；`md-editor` 加 `previewRenderer`(`components.preview`)/`height="100%"`/`wiki-md-editor` 类名；新增 `wiki/editor-preview.tsx`（复用 PageRenderer 仅正文预览）；`globals.css` 加 `.wiki-md-editor` 工具栏/字号增强；spec/plan 见 docs/superpowers/{specs,plans}/2026-06-24-markdown-editor-rework* |
| 2026-06-24 | `health/health-view.tsx` 加 "Fix issues" 按钮（`POST /api/fix` + `useJobStream` 追踪 `fix:*`，完成后自动重跑 lint）；`use-job-stream` 注册 `fix:*` 事件；spec/plan 见 docs/superpowers/{specs,plans}/2026-06-24-health-fix-findings* |
| 2026-06-24 | `settings-content.tsx` 的 "Agents" panel 移除 "MCP connection mode" 控件（MCP 功能整体移除，详见根 Changelog）；agent 配置控件由 5 个降为 4 个 |
| 2026-06-28 | 对话触发 Re-enrich：删除 `wiki/reenrich-button.tsx` 与 `wiki/reenrich-dialog.tsx`；`frontmatter-display` 不再渲染 Re-enrich 按钮；`chat/message-list.tsx` 导入 `toolActivityIcon/toolActivityVerb/summarizeToolArgs` 从 `@/lib/tool-activity`（不再内联）；chat UI 展示 `wiki.reenrich`（✨）工具活动 |
| 2026-06-27 | Cognitive Lens：`wiki/wiki-reading-view.tsx` 接入 `useLens`——**默认显示原文，`LensBar` 给「按画像重塑」按钮手动触发**（`lensRequested` 门控 enabled，不自动调 LLM；换页重置回原文）+ 重塑/原文切换 + 末尾 `LensFeedback`（太难/太浅→信号）；新增 `wiki/lens-feedback.tsx`；`layout/cognitive-lens-onboarding.tsx`（首次画像向导，挂在 `providers.tsx`）；`layout/settings-content.tsx` 加 `CognitiveLensPanel` + `settings-categories.ts` 加 `cognitive-lens` 分类；画像走 `/api/profile`、**不**写 Zustand。相关 hooks 见 `src/hooks/use-profile.ts`/`use-lens.ts` |
| 2026-06-28 | Job 详情弹窗：`shared/progress-toast.tsx` 加「查看详情/查看错误」入口（失败时红色）+ return 包 Fragment 渲染弹窗（透传 `events/status`，**不**新建第二条 SSE）；新增 `shared/job-detail-dialog.tsx`（全事件日志时间线 + 失败时 `GET /api/jobs/[id]` 取 `resultJson.error` 展全栈 + 一键复制；React Query `enabled: open && failed` + `staleTime:Infinity`；aria-id 按 jobId 派生）；消费 `lib/job-log.ts`（`eventLogLine`/`parseJobError`）纯函数。spec/plan 见 docs/superpowers/{specs,plans}/2026-06-28-job-detail-dialog* |
| 2026-06-28 | 统一阅读页功能菜单 + 英文化：新增 `wiki/page-actions.tsx`（`PageActions` 动作条 + `ReshapeStatus` 状态行）；`frontmatter-display`/`page-renderer` 改用 `actions`/`headerExtra` 插槽并移除 `editHref`；`wiki-reading-view` 删除旧顶部 Sources toolbar 与 LensBar，三控件（Edit/Sources/Reshape）并排进标题行；`lens-feedback`/`html-source-frame`/`page-editor`(retitle banner) 文案英文化。spec/plan 见 docs/superpowers/{specs,plans}/2026-06-28-unify-page-actions-i18n* |
| 2026-06-28 | Subject 体验重做：新增 `subjects/`（`subject-dialog` 统一创建/编辑/删除弹窗 + `augmentation-field` 英文分段控件 + `subjects-api` 共用 fetch）；新增 hook `use-switch-subject`（切换器+管理页卡片复用）；`providers.tsx` 挂载 `<SubjectDialog />`；ui-store 加瞬态 `subjectDialog`。spec/plan 见 docs/superpowers/{specs,plans}/2026-06-28-subject-ux-improvement* |
| 2026-06-29 | Subject 级联删除：`subjects/subject-dialog.tsx` 的 `EditSubjectBody` 危险区改 `canDelete = !isActive && slug !== 'general'`（允许删非空 subject，级联清理由后端处理）；两步确认 armed 态加页数警告；禁删态区分 `general`（"can't be deleted"）/active（"switch first"）；409 入站引用经既有 `error` 行呈现。spec/plan 见 docs/superpowers/{specs,plans}/2026-06-29-subject-cascade-delete* |
| 2026-06-30 | 选中正文文本悬浮追问：新增 `wiki/selection-ask-button.tsx` + `hooks/use-text-selection` + `lib/selection-text`；`ui-store` 加瞬态信箱 `pendingChatReference` + `askAboutSelection`/`consumePendingChatReference`；`chat-interface` embedded 变体消费信箱 pin 为引用 + 聚焦（并加 `prevPageSlugRef` 守卫防 StrictMode 双挂载清引用）；`wiki-reading-view` 两分支各包正文容器 ref 挂按钮。spec/plan 见 docs/superpowers/{specs,plans}/2026-06-30-selection-ask-floating-button* |
| 2026-06-30 | Per-subject 上次页面记忆：`hooks/use-switch-subject` 改为切换边界「记录离开页 + 恢复目标页 + 选中当前 subject no-op」；消费 `lib/subject-nav` 与 `ui-store.lastPageBySubject`/`rememberPage`；`subject-switcher`/`subjects` 卡片/`subject-dialog` 调用点无需改动。spec/plan 见 docs/superpowers/{specs,plans}/2026-06-30-per-subject-last-page-restore* |
| 2026-07-06 | Ingest 多任务支持：`global-job-tracker.tsx` 改为轮询 running+pending 聚合追踪；新增 `shared/jobs-panel.tsx`（聚合任务面板：多行、每 running 行独立 SSE、pending 行不建连接、completed 5s 自动移除、failed 常驻，行级详情复用 `JobDetailDialog`）；`progress-toast.tsx` 保留组件但不再被 tracker 直接挂载。spec/plan 见 docs/superpowers/{specs,plans}/2026-07-06-ingest-multi-task* |
| 2026-07-06 | Settings 表单统一重设计 | 新增 `ui/{switch,segmented,select}` 原语（AugmentationField 复用 Segmented）；`settings-rows` 重写为 6 个即时保存行原语（blur/Enter 提交 + 行级 spinner/✓/错误）；七个 panel 换 Switch/分段控件、删全部 Save 按钮；`settings-dialog` 去 languageDraft。spec/plan 见 docs/superpowers/{specs,plans}/2026-07-06-settings-form-redesign* |
| 2026-07-09 | Ask AI 表格渲染 + 引用列表折叠 | `chat/message-list.tsx` 新增 `MessageCitations` 组件（引用列表支持展开/折叠，仿 `layout/sidebar.tsx` "Sources" 分组模式，>3 条默认折叠、≤3 条默认展开，各消息独立维护本地状态）；`MarkdownText` 消费的 `renderMarkdown()`（`lib/markdown-client.ts`）接入 `remark-gfm` 后同步获得表格渲染能力。spec/plan 见 docs/superpowers/{specs,plans}/2026-07-09-ask-ai-table-citations-collapse* |
| 2026-07-10 | History 页两栏布局：`operation-list.tsx` 重构为宽屏两栏（本地 selectedId state，选中高亮仿 settings-nav）+ 窄屏保留内联展开；`OperationDiff`/`RevertButton`/API 不动。spec/plan 见 docs/superpowers/{specs,plans}/2026-07-10-history-two-column* |

---

_生成时间：2026-04-22 00:25:29_
