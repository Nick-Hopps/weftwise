[根目录](../../AGENTS.md) > [src](../) > **components**

> 一旦本文件夹内的设计系统原语、工作台骨架、子目录划分或组件边界发生变化，请同步更新本文档。

# `src/components/` — React UI 组件

## 模块职责

承载全应用的客户端 React 视图与交互组件，按职责分为无业务依赖的**设计系统原语**（`ui/`）与按领域划分的**业务组件**（`layout/`、`wiki/`、`chat/`、`search/`、`graph/`、`dashboard/`、`health/`、`history/`、`sources/`、`subjects/`、`tags/`、`tasks/`、`shared/`）。

## 核心约束与边界

- **客户端屏障**：所有使用 React state/effect 或浏览器 API 的文件顶部必须声明 `'use client'`；禁止直接 import `@/server/*`。
- **通信与 Subject**：所有接口请求统一经 `@/lib/api-fetch` 与 `useApiFetch()`（GET 自动附 `?subjectId=`，POST/PUT/PATCH 在 body 显式传 `subjectId`），禁止手写裸 `fetch('/api/...')`。
- **Subject 事实源**：页面路由以服务端渲染后挂载的 `subjects/page-subject-sync.tsx::PageSubjectSync` 为当前主题事实源，`providers.tsx::SubjectsBootstrap` 仅作兜底（守卫「store 先变、URL 后到」的竞态窗口）。
- **状态分层**：本机 UI 偏好与工作区状态存 `stores/ui-store.ts`（版本以 `UI_STORE_VERSION` 为准）；全局设置、读者背景等服务端事实走 React Query，不镜像到 Zustand。
- **侧栏调宽** `PanelResizer` 从当前渲染宽度接手。首次移动立即提交，后续同帧合并，相同宽度去重，结束或取消时刷新最后一次移动。Shell 保持导航分组状态引用稳定，`Sidebar` 和 `SidebarArticle` 按内容更新，无需随宽度重绘整列。
- **移动导航** 手机顶栏不挂载桌面面包屑。抽屉开启时用 `usePageDirectory` 读取当前主题，失败允许重试。文章保留可查找的续读链接，普通点击共用站内路由，修饰键走浏览器默认行为。按 24 行分块排版，当前项所在块始终参与布局。抽屉开启期间同时观察文章列表和整栏。旋转时允许滚动区切换和浏览器自动限位，来源晚到时只补足侧栏内的距离。进度或缓存目录请求失败时，即使滚动区尺寸不变，也按重试按钮出现和移除后的行位置重算。列表缩短后浏览器将旧位置限制在新上限时，继续跟随重排后的当前页。用户在布局稳定时滚动后不再跟随。按主题和当前页识别这次手动滚动，后台刷新跨过 24 行分块边界时也不拉回原文。
- **移动阅读字体** `Shell` 在手机进入阅读页时检查已到达的正文。只有存在关系符、二元运算符或数学斜体时才通过 `document.fonts` 提前请求对应的 KaTeX 字体。浏览器缺少字体接口或正文尚未到达时沿用 CSS 加载，不等待字体再显示正文。
- **拖动** 侧栏、问答浮窗、图片与图表预览在 `pointerdown` 取消默认行为后，为 `usePointerDrag` 传入 `capture` 手柄。捕获成功只设置局部样式，失去捕获、松手、取消、失焦或卸载都清理。捕获失败或从 Mermaid 预览的 SVG 链接内按下时沿用窗口监听与页面临时样式，保留链接点击。首页局部图触控用 `styleTarget` 把临时样式限制在图中，保留节点原生点击。轻触容许小于 8 px 的位移，空白区纵滑滚动页面、横滑平移图谱，单指可自由拖动节点。触屏拖动只在按下时用 `elementFromPoint` 判定画布内的实际起点，防止相邻标签被浏览器选为触控目标后误拖节点。局部图使用 `cancelOnResize`，窗口尺寸变化、失焦或系统取消时仅撤回本次未完成的位移。混用触屏、鼠标或笔时，只有发起拖动的指针能继续移动或结束手势。按下节点时读取一次实际热区直径，用于画布边界、节点间距与标签避让。移动端初始最上方节点位于画布高度的 11%，对应 22 px 热区半径。触控直径、环形布局或最小缩放变化后，须复核短屏双行图例下的八邻居间距。局部图和全屏图的标签都绕开部分露出的节点，节点中心在画布外时省略其标签。缩放或画布变窄时按实际直径复查，热区相交或拖动偏移导致额外越界时，按比例收回偏移。保留画布自身的平移、放大范围，再次拖动以当前显示位置起算。
- **问答底部面板** 手机手柄共用 `usePointerDrag`，只在起始指针正常松手时判断关闭距离与速度。移动过程只改面板的 `transform`，切到桌面或重新打开时复位，保留同一份会话和草稿。打开或恢复问答时，按 `data-initial-focus` 聚焦问题输入框，避免把后续输入写进正在等待审批的研究提纲。
- **问答引用** `ChatInterface` 显式聚焦引用入口，确保 WebKit 轻触后普通 Escape 只关闭引用列表并回到输入框。组词键和组合键不关闭。窄屏引用弹层相对面板定位，引用列表与已选段落分别纵向和横向滚动。引用满额后拒绝新选段时，保留 `role="alert"` 警告，空间不足时允许滚动阅读。与未发送草稿共存时优先显示警告、输入与发送，收起键盘后可切回另一份草稿。
- **移动输入** Shell 通过 `useMobileViewport` 按帧同步实际可见高度。主栏、设置面板、主题编辑与导入重名、研究提纲、采集登录与标签管理对话框的输入框在焦点或可见尺寸变化后只补滚仍被遮挡的距离，手动滚动不触发回拉。`revealField` 按提纲和主题弹窗实际可滚动的正文区补滚，短屏改为整窗滚动。提纲重新生成失败时，只向下补滚仍在输入的末行。生成期间手动滚动正文区或整窗后保留用户位置，已滚到底时继续露出按钮，再次输入才恢复跟随。浏览器可能在下一帧之后又滚动输入框，主栏与弹层只为多行输入的末尾光标补查一次。自动滚动未停时等 40ms 平静期，最多等 240ms，手动操作立即取消。编辑器自行跟踪光标。问答、搜索和编辑表单保持挂载。会话菜单按问答内容区限高，低矮时让保存标题表单在整张面板内定位。正文输入时目录跟随正文滚动，收起键盘后恢复吸顶。历史消息和待审批提纲平分问答面板的剩余高度，审批区保持高度上限，两区独立滚动。有审批卡、备用草稿或引用上限提示时，`ChatInterface` 为输入区标记 `data-has-extras`。短屏按需让草稿切换键和提示共用一行，键盘挤压时按焦点给提纲或普通问题留出空间，两份草稿持续挂载。设置导航和待审批提纲以 `data-keyboard-editing` 保持按下到点击之间的布局，切换输入区或收键盘时释放。重新提问先退出提纲编辑，恢复问题输入。系统键盘还在时若立刻切回同一提纲，视口监听按实际标记补回布局。版本对比弹窗在窄屏保留两栏正文的最小高度，整窗可滚动。编辑器极窄且低矮时，主按钮只显示图标并保留读屏名称。分屏编辑在用户滚动后按重排后的源码位置同步预览，键盘临时隐藏预览再恢复时也重新对齐。未手动移动时保留阅读锚点。按面板实际高度分配空间，窄屏关闭键盘后若高度不够上下分屏，就让源码和预览并排。低矮时隐藏的草稿切换行和分屏预览在收起键盘后恢复。问答在低矮窗口把会话操作和面板控制放在同一行，保留历史消息滚动。问答框重排或主动恢复提问时，复用 `revealDraftEnd` 显示末尾光标，即使键盘高度不变也保留中段编辑和选区。即使旋转后系统收起键盘，也要给输入和提交留位置。窄屏打开设置先聚焦关闭按钮，桌面保留搜索焦点。窄屏的跨分类保存提示与表单共用滚动区，编辑时按提示高度差补偿滚动。键盘挤压或表单过矮时保存栏随表单滚动。Markdown 输入层和高亮层须同步字号和行高。
- **移动热区** `WorkspacePage`、`WorkspaceToolbar`、`FilterInput` 提供样式入口，窄屏时放大操作区并为输入框清除按钮留位。低矮窗口中工具条随内容滚动。练习翻页按钮在窄屏下至少 44 × 44 px，题干独占下一行。保留正文行内链接的行距。
- **标签浏览** `useTagSearchParams` 就地替换筛选地址，保留主题、多值条件与其他参数。输入立即筛选，停顿 350 毫秒、失焦或变更其他条件时合并写入。保留当前历史状态，筛选只写一次，避免 App Router 的额外写入消耗共享额度。允许短时间连改四项，持续输入或切换时每 900 毫秒恢复一次写入额度。浏览器拒绝写入时只延后重试一次。站内跳转发起时、回退或卸载时取消待写入的地址，在渲染提交后对照实际地址，确保从手机侧栏重进原链接时能重置条件，并保留后退时的筛选。语言、全局任务、聊天、主题和标签治理的服务端刷新统一调用 `refreshWorkspace`，刷新前同步已写入的筛选地址。若旧响应提交时写回刷新前的地址，复用同一限流队列恢复期间输入的最新条件，真正跳转或后退不补写。标签详情与匹配列表复用 `useListNavigation` 的普通点击处理，按页面引用和筛选条件复用结果，单个列表共用日期格式。所有链接保留在文档中。
- **按需加载** `SettingsEntry` 与 `PageEditor` 通过 `useOnDemandComponent` 在首次打开设置或富预览时下载对应模块，失败可重试。设置加载期间即可关闭，首次加载成功后保留原弹窗的保存生命周期。`SettingsEntry` 将同一个 `DialogFocusSession` 传给占位和正式表单。只在原弹层已移除或正退场时接管其返回目标，在绘制前直接聚焦新控件。侧栏和加载占位在交接后不再中途还焦，真正退出时恢复最初入口。被覆盖但未关闭的弹层保留自己的返回目标。纯源码编辑无需读取全部页面，预览和分屏共用主题页面缓存，预览就绪时按阅读位置重新定位。
- **任务事件流** `useJobStream` 只接收当前连接的回调，只有单独发出的合成 `final` 才确认终态。完成、连接错误、切换任务或卸载时同时解绑命名事件、默认消息、错误回调并关闭连接。同任务重连保留真实事件 ID，切换任务清空。
- **任务日志** `JobDetailDialog` 复用任务详情的有序事件流，按事件引用复用旧行，过滤合成终态。保留全部真实日志。`LogViewport` 在 React 插入新行前用 `getSnapshotBeforeUpdate` 读取已重排的旧列表。窗口变矮或行数增加时，先前贴底且位置未变仍随底部移动，同位置的迟到通知不改变判断。即使滚动通知尚未派发，连续上翻累计达到 24 px 仍保留位置，回到底部恢复跟随。
- **AI 与模型** 每次打开设置由 `settings-dialog.tsx` 发起一次 CLI 发现，按弹窗会话隔离。仅正向匹配后展示「本地订阅」。`settings-models.tsx` 汇总任务、API 连接与自动化三份独立草稿，保留跨页签编辑和关闭确认。分类和页签共用双语搜索索引。切换界面语言后保留正在编辑的任务行，专用任务同时显示只读和配置来源。默认模型与任务模型的编辑表单共用字段尺寸和排版，服务商与模型名称两栏保持等高。`settings-model-icon.tsx` 根据服务商类型和模型 ID 分别选择 `public/model-icons/` 内的本地图标。兼容网关不根据配置名猜测品牌，未知名称显示通用图标。模型配置重载失败时，即使有缓存也要提示并提供重试入口。编辑期间固定脱敏配置快照，重载导致版本变化时保留草稿并阻止过期提交。模型访问受限时仍可保存自动化。Codex、Claude Code、Antigravity、Copilot、Pi、Qwen Code 和 OpenCode 可用于文本任务。后四者仅标记安装，Antigravity 通过 agy login --status 显示连接。连接目录的配置说明不得作为授权或订阅生效的依据。
- **API 连接** `settings-model-api.tsx` 提供新增与编辑，文件连接只读。仅显式勾选或首次配置时设为默认，首次配置提示后台任务可能立即计费。密钥只存在于编辑表单，不进 React Query 或持久化状态。保存后用脱敏响应刷新任务选项，并刷新联网搜索可用账号。草稿保留原版本并检查冲突。发生冲突时，重载失败保留表单和重试入口，成功后才退出编辑。Ollama 清空默认地址不要求重新填写原密钥。
- **云 OAuth** 独立于 CLI 发现，探测结果返回时保持授权面板挂载，不计入只读文件 API 清单，按服务展示授权、验证与断开，区分本地已保存和验证结果。手动保存任务时才改变路由。显式选择和取消单独配置分别检查目标与默认模型授权。另一窗口断开后刷新状态并保留当前草稿。已保存但无法解密时可确认断开并重连。轮询临时失败时保留授权链接并退避重试，取消或卸载时停止。
- **联网搜索** `settings-forms.tsx` 单选服务，主动选择与密钥草稿分别记录，密钥绑定输入时的服务，切换时清除未提交的输入与移除选项。撤销密钥编辑时仅保留主动选择。刷新时发现操作已完成则释放对应草稿，避免条数修改误切服务。服务名称纳入双语搜索。按工作台脱敏状态展示复用说明、模型账号下拉框或独立密钥输入。模型服务选择与密钥草稿绑定开始编辑时的版本。后台刷新发现版本变化时撤销过期草稿并提示核对，与 409 冲突共用 `settings-rows.tsx` 的核对保存入口。保存失败后刷新发现账号变化时，核对提示优先于通用错误。草稿全部撤销时只提示已撤销。面板隐藏时将撤销提示保留到用户切回，不计入未保存修改，关闭弹窗时清空。手选账号失效后须重新选择或确认独立密钥。暂停时仍可修改条数，无账号时本机和非本机都可直接移除旧独立密钥。非本机通过暂停提示引导用户回本机重选账号或确认密钥。草稿随服务切换清除，保存失败后刷新账号状态。
- **个性化** `settings-forms.tsx` 通过 `use-profile.ts` 读取全局个人背景与分主题讲解起点。默认选择当前主题，按主题 ID 保留草稿，不切换工作区，保存时只提交改动项。缓存缺少当前主题时等待刷新，失败可重试。工作区未初始化或已选主题失效时不默认选首项。手动选择或输入后固定编辑目标。失效草稿阻止整批保存，允许单独移除失效草稿。
- **任务模型** `settings-model-routes.tsx` 仅在生效配置有 `connection` 且模型值为 `default` 时显示客户端名称与「CLI 默认」，保留任务配置来源。默认卡片、任务列表、搜索和读屏共用展示内容，搜索仍匹配原始值，编辑和保存沿用原始模型 ID。
- **外观与阅读**：`settings-appearance.tsx` 提供宋体、黑体和霞鹜文楷，双语设置搜索支持字体名。样张即时预览，`use-reading-preferences.ts` 合并调整并自动保存。
- **设置中的用量统计**：`settings-usage.tsx` 用全局 `apiFetch` 查询全部或显式指定的项目，默认 30 天。`usage-charts.tsx` 展示服务器时间趋势及任务与模型的 Token 排行，时间刻度按柱子中心定位并限制在图内，切换表格复用同一查询与筛选条件。
- **样式与遮罩**：样式一律走 Tailwind + `cn()` + CSS 变量主题令牌；写在页面 JSX 中的全屏弹窗必须包在 `ui/overlay-portal.tsx::OverlayPortal` 中挂载至 `document.body`，并通过 `hooks/use-dialog-focus.ts` 与 `hooks/use-motion-presence.ts` 维护焦点栈与退场动效。
- **暖纸视觉与拟物纸面**：工作台沿用暖灰与靛蓝操作色。Wiki 正文在暖纸上居中，阅读容器宽度达到 690px 时显示鼠尾草绿书签和两层薄页边。书签按纸边留白避让标题，标签按正文行宽换行。块级公式用上下渐隐细线分隔，长公式局部滚动并为右侧复制按钮预留空间。纸纹、标签、印章日期、回形针便签、荧光笔标题和线条化表格由 `globals.css` 的主题令牌和样式驱动，组件保留语义结构。
- **正文交互与渲染边界**：仅 Wiki 阅读页向 `wiki/page-renderer.tsx` 显式授予 `interactive` 能力（quiz 判分与换题）。QuizMasteryContext 按服务端页面的 subjectId 和 slug 取历史，掌握度请求及重试固定使用缓存键的主题，只为已授权测验提供历史与刷新回调，不触发正文重解析；高亮走独立几何覆盖层（`highlights-layer.tsx`），不改写正文 DOM 结构；未并入解释卡与高亮只写 DB。
- **正文链接与高亮** `WikiReadingView` 和 `PageRenderer` 传递目录确认的 `slugTitles`。`SelectionAskButton` 随可见选区传递可选的 `linkPoint`，新选区包含去除两端空白后的末字符位置，`HighlightsLayer` 按原链接与标题的映射还原高亮，禁止把无法复原的选区转移给重复词。
- **练习切题** `wiki/quiz-block.tsx` 在同一张卡片内显示原题或一道临时题。原题排在首位，生成成功后追加并切到末题。左右箭头只浏览当前块内已有的题，逐题保留看答案和自评状态。生成与自评保存期间禁止切题。外题切换时隐藏并保留含内题的原文子树，防止内题丢失已保存的自评状态。正文块锚点始终在卡片外层，临时题和操作区不参与正文选区或高亮。操作区禁用文字选择。`useTextSelection` 检查跨块选区与临时题的交集，穿过临时题或存在多段非连续选区时保留原生选择，收起选区工具栏。
- **阅读页组件标识**：选区工具按原文版本重置，阅读反馈按换行归一后的正文版本重置。两个版本值可能相同，同级组件的 React key 须带各自的用途前缀。
- **移动目录** 紧凑目录展开时依照未缩放的行位置和滚动区高度露出当前章节，避免入场动效导致长目录偏移。右侧抽屉打开时，原有紧凑目录留等高的无交互占位，`readingInset` 仍计入其高度。保留正文操作区和滚动位置，永久停靠时才移除占位。
- **阅读滚动**：锚点测量按动画帧合并，滚动和尺寸变化同帧时优先记录已变化的滚动位置，纯尺寸变化仍补偿原锚点。同帧换栏在旧容器 ref 解绑、节点仍在文档时只采样当前位置，不执行旧列的尺寸补偿，只有内层滚动触发高亮重画。共享滑块用 transform 跟踪位置，显示期间按 DOM 变化刷新模态框判断。松手后悬停静止 800 ms 停止逐帧测量，文字换行、字体加载结束、图片加载、原生详情展开收起、尺寸、祖先样式或结构变化时再合帧更新。只在拖动时监听发起手势的指针，每次移动前检查容器和模态层。按住期间按最新行程和按下时的相对位置换算，内容增长时不逆着手势移动。取消、失去捕获、失焦、容器失活或卸载时释放拖动和跟随，忽略同容器同位置的迟到写入通知。
- **长文目录与进度**：目录和位置快照按标题顺序二分读取实时坐标，目录通过 ID 查找当前正文节点。来源切栏、重排及保存位置复用 `firstBlockBelow` 定位首个底边仍在阅读线下方的正文块。紧凑目录放在阅读容器或 `.wiki-reading-layout` 的直接子级。右栏通过 `followOutlineBy` 滚动目录页签，自动跟随不抢正文滑块，手动滚动仍按实际容器显示。切换章节复用其余目录项。进度条用 scaleX 展示正文范围，读完证据达标后同时停止计时与滚动监听。
- **连续滚动**：`ArticleToc`、`ReadingProgress` 和 `useTextSelection` 通过 `useDistinctState` 在入队前比较最近派发的值。相同章节、空选区和已到顶的进度不重复提交。顶线按帧更新 transform，窄屏去掉过渡。目录显示时才同步百分比和无障碍进度，重新打开先补齐当前值。该钩子只接收明确的新值，函数式更新仍用 React 原有的 `useState`。
- **流式文本**：问答和深入解释共用 `chat/message-stream-batcher.ts` 按帧提交累积文本。解释卡创建和完成直接写入查询缓存。首个终态立即结束读取和流态展示，无需等待 EOF，已排队的例图继续轮询。停止、报错和离开页面时取消待绘制的文本。消息列表只在非空时观察滚动容器，收到共享滑块的同步通知和原生滚动时均按实际位置记录跟随状态。重排和拖动交错时优先使用本次实际位移，暂停后同位置的重复通知不恢复跟随。`MessageRows` 在写入前检查旧列表的位置，位置变化时按重排后的旧上限区分收紧与上翻。动画帧和尺寸观察器在跟随前再核对实际位置。首答完成或首张审批卡绑定编号时保留当前列表和位置，主动切换会话由历史恢复流程重置。回到底部、发送新问题或清空后恢复跟随。
- **问答加载**：首次挂载消息列表即异步载入 `chat/markdown-text.tsx`，输入和建议提问立即可用。只复用渲染组件，分包下载失败时显示纯文本。阅读正文不经过这条异步路径。
- **阅读切页**：Shell 和 Header 按字段订阅，rememberPage 同主题同路径跳过持久化。优先使用服务端下发的 headings，缺省才解析目录。无来源页不读取分栏偏好。同主题过渡保留停靠检查器的槽位，身份就绪后才挂载关联和信息查询，跨主题或离开阅读立即清理。关联和信息使用独立的 page-detail 元数据缓存，只可从成功且未失效的完整详情初始化，不能向聊天提供缺少正文的响应。阅读器不依赖首屏传入原始来源名。信息栏优先显示 `sourceInfo` 的真实关联和手写出处，标明简报用途与本地网页快照。正文仅在打开对照后读取，旧详情只有页头时保留匹配回退。旧缓存与服务端使用相同的地址脱敏与本地路径匹配规则，包括截断的来源标题。
- **停靠栏状态**：`ReadingDockProvider` 跨页常驻，`WikiReadingView` 只在有来源时登记打开回调，在有批注时同步数量。失去来源、最后一条批注消失或卸载时由登记方复位。空页重复派发 `null` 和 `0` 会在跳过渲染的 React 状态队列中积累更新。
- **Mermaid**：正文在距离视口 300px 内触发绘图，预览和无 IntersectionObserver 的环境立即渲染。按源码与明暗主题缓存最近最多 32 张成功的图，键、SVG 与渲染 ID 合计不超过 2,097,152 个 UTF-16 码元，超大图正常展示但跳过缓存。挂载时区分实例 ID。渲染失败显示源码，保留空绘图容器供切回主题时恢复。
- **公式复制**：块级公式保留 CopyTool，行内公式共用 InlineMathTools 的无文本按钮模板和点击处理，模板引用保持稳定以保留未变公式的 Range。复制优先读取转义保留的 CR 或 CRLF 公式和兼容排版前的原始 TeX，其余公式取 MathML 的 annotation。链接内禁用媒体增强。
- **关系图谱** 未命中坐标缓存时，画布和线程均按实际视口执行 grid，保留 COSE 第一轮计算需要的节点包围盒。小图直接完成 COSE。较大图按节点对和边数分帧，达到 180 节点且未复用初始位置时，优先交给浏览器临时 Web Worker。线程只接收视口、节点外径和按序号表示的边。脚本 1.5 秒未启动、线程出错或结果无效时回退到分帧计算。两条路径共用布局参数，完成后才显示画布。退出、重试或启动失败要先取消请求、线程和未完成布局，再停止模拟、销毁实例。主动停止同样会触发 layoutstop，不能再启动模拟。
- **图谱画布** `useWikiGraph` 记录当前专用容器的画布。Cytoscape 通知 `mount`、`unmount` 或 `destroy` 时，只将上一组已脱离文档的画布宽度置零。迁移完成后记录新容器的画布。退场动画期间保留原尺寸，使用中的画布始终按设备像素密度绘制。
- **图谱焦点** 主题配色或结构/掌握度模式变更时替换样式表。Cytoscape 在画布迁移时重装初始样式，若已切换配色或图层，在 mount 事件内恢复。切换焦点仅对带有高亮或弱化类的元素清除旧状态，避免对无关元素触发样式重算。小图加载完成时根据最新文章居中一次，后续选择保留手动视口。
- **首页重开全图** 每次都取最新数据。关闭即停止请求、布局与模拟，立即锁定已显示实例的节点、平移与缩放，忽略迟到的悬停事件。保留末帧到退场结束。动画中重开使用新的会话 key，重置选点和图层。阅读侧栏的全屏切换沿用原图。Explorer 在当前主题内只保留一份完成的 COSE 坐标，按主题 ID、画布尺寸、节点 ID 和大小、连线端点及顺序核对。线程失败后，主线程回退前按 `layoutInput` 核对画布宽高和各节点外径。尺寸变化时跳过本次缓存，单纯换色仍可复用。超过 8,192 个元素或键长超过 131,072 个 UTF-16 码元时不缓存。只复制模拟开始前的数值，不能保留实例、标签、DOM 或拖动状态。
- **图谱动画** 单个实例的节点和边在布局后固定，每帧读一次各节点坐标，批量更新未被拖动的节点。标签按候选上沿分行查找障碍，保留优先级、宽度与四个方向的尝试顺序。隐藏状态、宽度和位置改变时才写 DOM。全屏查找节点时只移动检索框和列表，极矮横屏并排。清空按钮与选项在按下时均保留输入焦点，避免浮层在点击前移走。选中节点后仅在键盘缩短视口时释放输入焦点。
- **主题信息生成** 新建时留空 slug 由服务端在提交时生成，提交时同步拦截重复请求，等待创建时锁定表单内容并允许关闭，失败恢复编辑并展开自定义框。短窗内标题、字段和错误栏一起滚动。编辑弹窗按字段保存草稿，后台补全和跨窗口刷新仅更新未改字段，图标与颜色分别处理。改回缓存值的字段退出草稿，后续更新不回写旧值。`GlobalJobTracker` 对描述完成静默刷新主题缓存，包括两轮查询之间结束的任务。同轮有其他完成任务时共用一次主题列表刷新。聊天确认重置成功后刷新主题列表，更新简介与统计。
- **主题卡片与弹窗**：书架采用带纸纹和图标水印的封面，当前主题用深色封面、徽标旁的白底「当前」胶囊与主题色投影标识，仅保留自身 1px 主题色边框。列表将标记移到标题旁，宽列表统计靠右，窄列表统计独占底行。设置弹窗为单栏四段（编辑模式含「管理与危险操作」），编辑时固定显示已保存的名称和统计，徽标与底纹跟随草稿外观。卡片与弹窗共用 `SubjectCounts`，来源数未知时省略，零值照常显示。
- **Health 门控边界**：`health/health-view.tsx` 与 `remediation-ui.ts` 按 `action + target` 粒度门控（逐条与批量互不阻塞），客户端仅渲染服务端 `HealthSnapshot.remediations` 返回的 plan 动作，不按 finding type 猜测动作。

## 成员清单

### 顶层 Providers 与错误边界

| 文件 | 职责 |
|------|------|
| `providers.tsx` | 根客户端容器：`QueryClientProvider`、`DeviceAppearance`、`SubjectsBootstrap`、`GlobalJobTracker` 与全局弹层 |
| `wenkai-font.tsx` | 根布局仅在已选文楷时引入对应字体样式。`providers.tsx` 在动态导入处处理可选分包失败，避免异常穿过根布局，保留阅读偏好，正文沿用 CSS 字体栈。设置分包复用样式以供预览 |
| `i18n-provider.tsx` | 客户端国际化上下文（`I18nProvider` / `useI18n`）与 locale cookie 同步 |
| `error-boundary.tsx` | React 错误边界，包裹 `(app)/layout.tsx` 主内容区 |

### 领域子目录

| 目录 | 成员文件 | 职责 |
|------|----------|------|
| `ui/` | `button.tsx`, `icon-button.tsx`, `input.tsx`, `filter-input.tsx`, `kbd.tsx`, `panel.tsx`, `tag.tsx`, `separator.tsx`, `tabs.tsx`, `switch.tsx`, `segmented.tsx`, `select.tsx`, `workspace-page.tsx`, `management-browser.tsx`, `motion-disclosure.tsx`, `overlay-portal.tsx` | 无业务逻辑设计系统原语（CVA + Tailwind + CSS 变量）、知识管理双栏骨架与全屏遮罩 portal |
| `layout/` | `shell.tsx`, `workspace-layout.ts`, `panel-resizer.tsx`, `header.tsx`, `sidebar.tsx`, `sidebar-article.tsx`, `sidebar-order.ts`, `subject-switcher.tsx`, `context-panel.tsx`, `context-panel-sheet.tsx`, `context-panel-context-tab.tsx`, `context-panel-chat-tab.tsx`, `reading-dock.tsx`, `ask-ai-floating-panel.tsx`, `settings-entry.tsx`, `settings-dialog.tsx`, `settings-nav.tsx`, `settings-content.tsx`, `settings-usage.tsx`, `usage-charts.tsx`, `settings-categories.ts`, `settings-rows.tsx`, `settings-forms.tsx`, `settings-appearance.tsx`, `settings-models.tsx`, `settings-model-routes.tsx`, `settings-model-icon.tsx`, `settings-model-connections.tsx`, `settings-model-api.tsx`, `settings-model-oauth.tsx`, `settings-model-catalog.ts`, `use-reading-preferences.ts`, `use-workspace-shortcuts.ts`, `shortcuts-dialog.tsx` | 应用骨架（固定左栏、主工作区、可停靠/抽屉式 `ContextPanel` 与悬浮 Ask AI 面板）、七分类设置中心与全局快捷键 |
| `wiki/` | `wiki-reading-view.tsx`, `page-renderer.tsx`, `page-actions.tsx`, `page-skeleton.tsx`, `page-notes-list.tsx`, `frontmatter-display.tsx`, `callout-icon.tsx`, `article-toc.tsx`, `reading-progress.tsx`, `reading-position.ts`, `reading-tracker.ts`, `reading-visit.ts`, `reading-updates.tsx`, `reading-connections.tsx`, `reading-footer.tsx`, `reading-media.tsx`, `use-page-read-beacon.ts`, `use-reader-popover.ts`, `use-reading-resize-anchor.ts`, `wiki-link.tsx`, `wiki-link-peek.tsx`, `tag-link.tsx`, `quiz-block.tsx`, `mermaid-diagram.tsx`, `mermaid-svg.tsx`, `mermaid-preview.tsx`, `mermaid-theme.ts`, `selection-ask-button.tsx`, `explain-cards-layer.tsx`, `explain-card.tsx`, `highlights-layer.tsx`, `highlight-swatches.tsx`, `highlight-edit-popover.tsx`, `source-comparison.tsx`, `source-position.ts`, `html-source-frame.tsx`, `url-source-preview.tsx`, `page-editor.tsx`, `page-editor-pages-query.ts`, `md-editor.tsx`, `editor-tools.tsx`, `editor-state.ts`, `editor-compare.tsx`, `editor-preview.tsx`, `deferred-editor-preview.tsx`, `retitle-notice.tsx` | Wiki 阅读器（进度追踪、目录、双链预览、Mermaid/KaTeX/媒体、测验自评与换题、四色高亮覆盖层、深入解释卡、原文对照）与版本化 Markdown 编辑器 |
| `chat/` | `chat-interface.tsx`, `use-chat-draft.ts`, `chat-toolbar.tsx`, `conversation-switcher.tsx`, `chat-message.ts`, `message-list.tsx`, `markdown-text.tsx`, `message-scroll.ts`, `message-stream-batcher.ts`, `pending-action-card.tsx`, `pending-action-state.ts`, `reset-confirmation-state.ts`, `save-to-wiki-button.tsx` | Ask AI 多轮对话、选区/页面/来源引用管理、流式合帧渲染、审批预览卡片（不联网的提示词采集保留用户确认原文）、重置二次确认与保存到 Wiki |
| `search/` | `command-palette.tsx`, `search-preview.tsx` | `⌘K` 跨/单主题搜索、最近阅读、`>` 快捷指令模式与右侧实时片段预览。`SearchPreview` 按面板实际可见性请求正文节选，收起时取消，重新显示后只取当前项 |
| `dashboard/` | `explorer.tsx`, `exploration.ts`, `full-map.tsx`, `continue-reading.tsx`, `recent-pages.tsx`, `due-for-review.tsx`, `reading-art.tsx` | 探索首页：未读完续读、局部知识图探索器、全图入口、到期复习清单与最近更新。窄屏阅读记录、复习展开与全部历史入口保留 44px 触控高度 |
| `graph/` | `use-wiki-graph.ts`, `graph-data.ts`, `graph-layout.ts`, `layout-thread.ts`, `cose.worker.ts`, `force-simulation.ts`, `graph-stylesheet.ts`, `graph-labels.tsx`, `label-placement.ts`, `graph-navigator.tsx`, `mini-graph-view.tsx`, `fullscreen-graph.tsx`, `mastery-layer.ts`, `mastery-inspector.tsx`, `empty-graph-state.tsx` | Cytoscape 迷你图与全屏图谱、避让标签布局及结构/掌握度双模式图层与证据检视器 |
| `health/` | `health-view.tsx`, `finding-browser.tsx`, `finding-row.tsx`, `lint-findings.ts`, `remediation-ui.ts`, `postcondition-summary.ts`, `research-backlog-section.tsx`, `research-brief-dialog.tsx`, `research-candidates-dialog.tsx` | 知识库体检工作台。提示词采集保留确认的简报原文。按 `action+target` 门控的逐条/批量处置、研究提示词弹窗与候选审批/取文确认 |
| `history/` | `operation-list.tsx`, `operation-diff.tsx`, `revert-button.tsx` | 版本历史与阅读记录双栏视图、按文件分类 diff 与前向 Saga 确认回滚 |
| `sources/` | `sources-view.tsx` | 来源目录、格式筛选、有界预览及孤儿来源重采/删除。来源对照与详情共用 `SourceBody`，编码错误时明确提示。指定来源在资料就绪后、首次挂载预览之前生效一次，避免短暂加载另一份原件，同一请求不覆盖手动切换。本地网页阅读模式保留原生与美元定界符、公式原文、转义符和图片说明，不请求外站图片，普通引用链接仍可点击 |
| `subjects/` | `subject-badge.tsx`, `subject-counts.tsx`, `subject-dialog.tsx`, `import-conflict-dialog.tsx`, `augmentation-field.tsx`, `page-subject-sync.tsx`, `subjects-api.ts`, `use-subject-directory.ts` | 主题外观、创建/编辑弹窗、ZIP 导入冲突处理、目录查询与页面声明主题同步 |
| `tags/` | `tags-index-view.tsx`, `tag-pages-view.tsx`, `tag-review-queue.tsx`, `tag-governance-dialog.tsx`, `tag-governance-state.ts`, `use-tag-search-params.ts`, `tags-route-fallback.tsx` | 标签索引、多标签 AND/OR 组合浏览、Review 队列与 Rename/Merge/Delete 审批治理 |
| `tasks/` | `task-center.tsx`, `task-detail.tsx`, `task-actions.tsx` | 跨主题任务中心列表、全量历史 SSE 日志详情及取消/重试/URL 认证动作。正文冲突、无效计划或无法匹配的原文及分块须说明原因并提示模型额度、另行确认从头采集。分块变化的失败摘要跟随界面语言，日志保留原始错误。普通重试收到 409 后也要再次确认。只有看到来源变化提示并确认，才同意使用变更后的研究资料 |
| `shared/` | `weftwise-mark.tsx`, `reading-ring.tsx`, `global-job-tracker.tsx`, `jobs-panel.tsx`, `jobs-panel-state.ts`, `task-status.tsx`, `job-detail-dialog.tsx`, `tool-activity-icon.tsx`, `url-auth-recovery-state.ts`, `scrollbar-autohide.tsx` | 双带 w 标志、阅读进度环、全局任务轮询/通知面板、工具活动图标与浮动滚动条。采集的后台标签复用 `useTaskActivity` 摘要及 `recovered` 补查结果，复用中的任务由 `observeReused` 交给下一次全局查询，不另开轮询或 SSE，不触发新任务事件 |
