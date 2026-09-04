# Spec：高亮上色改为几何覆盖层（等高色带）

- 日期：2026-09-04
- 状态：Nick 已选方案 B 与色带样式 A，待 plan 后实现
- 前置：`docs/specs/2026-09-04-text-highlight.md`（数据模型、锚点、API 全部不变）

## 一、问题

`::highlight()` 只给文本节点的字形盒子上色。KaTeX 用空的 `.mspace` 元素加 margin 撑间距、用 `strut` 撑高、字号 1.21× 正文，于是正文与公式混排时高亮变成一串高低不齐的小色块。另外 KaTeX 在 DOM 里保留一份不可见的 MathML 与 LaTeX 源码文本，`Range.toString()` 不感知 CSS，跨公式高亮存下的 `quote` 含重复符号与源码（如 `Ax=bA\mathbf{x}=\mathbf{b}Ax=b`），可读性差、锚点比必要的更脆。

## 二、决策

| # | 决策 | 理由 |
|---|------|------|
| O1 | 放弃 CSS Custom Highlight API，改为**几何覆盖层**：由 Range 的 `getClientRects()` 计算矩形，按行合并成色带，用绝对定位 div 绘制 | 与 DOM 结构完全无关，公式 / 粗体 / 链接一视同仁；同时消除对新 API 的依赖（原 plan R1） |
| O2 | 色带**每行一条、等高**：高度 = 该块的 `line-height` 向内收 2px（上下各 1px），垂直位置以该行所有矩形的中点为中心；行的划分按矩形垂直重叠聚类 | Nick 拍板 A：所有行、所有内容一致，公式所在行不更高，MarginNote 观感 |
| O3 | ~~覆盖层放在文字**下方**~~ → **改为文字之上 + 半透明**（评审 I-2 推翻）：容器内插入 `position:absolute; top/left:0; pointer-events:none` 的层作为**最后一个子节点**且不设 z-index（同为 z-auto 时后来者在上），正文不加 z-index；色带用 `mix-blend-mode`：`darken`（浅）/ `lighten`（暗），见下方补充 | 原判据「正文容器无自身背景」只对最外层成立：代码块、行内 `code`、callout、表头都有背景色，画在下方会被完全挡住（实测）。附带收益：正文不再建栈上下文，`wiki-link` 的 hover peek 层级恢复正常 |
| O4 | 命中判定改为**纯几何**：容器 click 时，用 `clientX/Y` 查哪条色带矩形包含该点 → 打开编辑态。删除 `caretPositionFromPoint` 路径 | 色带矩形本来就有，不再需要浏览器差异化 API；浮层放行逻辑保留 |
| O5 | 重算时机：`ResizeObserver`（容器）+ `document.fonts.ready` + 容器子树 `MutationObserver`（childList/subtree/characterData，rAF 合并）+ 图片 `load` 事件委托；`body` / `highlights` 变化重建 Range | 覆盖 mermaid 异步渲染、字体晚到、图片撑开布局、quiz 展开等所有会移动文字的情形，顺带修掉上一轮记录不改的 M-10 |
| O6 | 引入**可见文本投影**：`textOffsetInBlock` / `computeTextOccurrence` 的输入与 `findQuoteRange` 的搜索文本改为「跳过 `.katex-mathml` 子树」的文本；**高亮的** `quote` 由同一投影切片得出，不再用 `Range.toString()`（Ask AI 与深入解释卡片的选区文本不在本轮范围，见第七节 M-7） | 存下的 `quote` 回到用户看到的样子（`Ax=b`），锚点不再依赖 KaTeX 的隐藏结构。真实库 0 行高亮，无迁移 |
| O7 | 覆盖层 div 的绘制不经 React 逐 div 渲染，而是在 effect 内直接管理该层的子节点 | 一次滚动 / resize 可能重算几十条矩形，走 React 状态会带来无意义的 reconcile；该层是我们自己创建的 DOM，不与 rehype-react 冲突 |
| O8 | 滚动不重算：色带用**容器坐标**（相对覆盖层左上角），随容器一起滚动 | Sources 分栏模式容器自身滚动、普通模式主区滚动，两种情形色带都自然跟随 |

## 三、约束

- C1 数据模型、API、`page_highlights` 表、锚点契约一行不改；仅上色层与选区文本投影变化。
- C2 不改 rehype-react 生成的 DOM 结构；允许在正文外包一层定位容器、在容器内追加我们自己的覆盖层节点。
- C3 `globals.css` 的 `::highlight()` 规则与 `wh-*` 名字删除；四个 `--color-highlight-*` 变量保留供色带与色点使用。
- C4 覆盖层 `pointer-events:none`，不得影响文本选择与链接点击。

## 四、成功标准

- S1 正文与公式混排的一句话高亮为**一条连续等高色带**（截图对照本 spec 第一节的问题图）。
- S2 多行高亮：每行一条色带，上下边缘对齐；行首行尾不越出文字。
- S3 窗口缩放、字体加载、mermaid 渲染完成后色带位置正确；Sources 分栏滚动时色带跟随。
- S4 点击色带内任意位置弹编辑态；改色 / 删除仍即时生效；点击色带外收起。
- S5 跨公式选区存下的 `quote` 为可见文本（不含 MathML 重复与 LaTeX 源码）；纯文本、含公式、含粗体三类块的 `findQuoteRange` 单测通过。
- S6 `npm run lint` 无 error、tsc 干净、全量 vitest 通过；现有 `highlights-layer.test.tsx` 改为几何断言后仍锁住「浮层内部点击不收起」等不变量。

## 五、不做

- 行首行尾的连接装饰；高亮备注；跨块高亮。（色带保留 2px 圆角——抗锯齿级，视觉上更接近马克笔，与「不做装饰」不冲突。）

## 六、验证记录（2026-09-04）

自动化：`npm run lint` 无 error；`npx tsc --noEmit` 无错误；全量 vitest **352 文件 / 3168 用例通过**（新增 `highlight-geometry` 12 条、`highlights-layer` 重写为 10 条几何断言）。

实机（`npm run dev` @3124，隔离数据副本，Chromium）：

| 标准 | 结论 |
|---|---|
| S1 | 「求解形如 $A\mathbf{x}=\mathbf{b}$ 的线性方程组——」整句高亮为**一条连续等高色带**（26px），公式被完整覆盖、符号之间无留白，对照第一节问题图已解决 |
| S2 | 跨两行高亮各一条色带，高度一致（均 26px），行首行尾不越出文字 |
| S3 | 视口 1400px → 700px 后色带从两条重排为一条、位置随之更新；暗色模式色带为 `rgb(32,78,140)`，文字清晰；普通模式滚动 400px 后色带与公式偏差恒 1px；容器自身滚动（分栏模式坐标系）250px 后偏差 2px，均仍覆盖 |
| S4 | 点击色带弹编辑态且当前色标记正确（黄 `aria-pressed=true`）；改色黄→蓝落库并即时重绘两条色带；删除后 DB 0 行、色带 0 条、覆盖层仍在 |
| S5 | 跨公式选区存下的 `quote` 为 `何求解形如 Ax=b 的线性方程组—`（可见文本，无 MathML 重复与 LaTeX 源码）；纯文本 / 含公式 / 含 inline 元素三类块的纯函数单测通过 |
| S6 | 见上 |

### 实现期说明

- **视口 1200px → 900px 色带不动不是缺陷**：正文有最大宽度约束，该区间内不换行，布局本就不变。真正的换行阈值在 700px 附近，实测色带随之重排。
- **`MutationObserver` 必须忽略自身层**：`replaceChildren` 写色带会再次触发观察者，不过滤即死循环。
- **jsdom 无布局也无 `ResizeObserver`**：层级测试 stub `Range.getClientRects` / `getBoundingClientRect` 与 `ResizeObserver`，几何规则本身由纯函数测试锁定，两层各测各的。
- **上一轮 spec 的 D4（Custom Highlight API）与记录不改的 M-10（live Range 随重排静默失效）均由本 spec 取代**：D4 换成覆盖层，M-10 由 O5 的重绘时机覆盖。

### 隐藏内容的判据边界（自查结论）

实机扫描发现正文块内除 KaTeX 的 `annotation` 外，还有 quiz callout 的折叠答案（`[data-quiz-answer][hidden]`，在 `[data-md-block-start]` **内部**）也计入 `textContent`。**刻意不把它排除**：

- 该答案用 `hidden` 属性切换，文本始终在 DOM 里。投影含它 → 展开/收起不改变投影 → 已存高亮的 offset/occurrence 稳定。
- 若按「可见」泛化地排除所有隐藏内容，读者一点「显示答案」投影就变长，同一高亮的 occurrence 立即失效，色带错位或消失——比「quote 理论上可含不可见文字」严重得多（而后者实际不可能发生：`display:none` 的文本选不中）。

故投影的判据是「**永久**不可见且是同一段文本的重复」，目前只有 `.katex-mathml` 满足。已补两条单测锁住这个取舍与 `className` 非字符串（SVG）不抛错。

## 七、评审处置（2026-09-04，干净上下文子代理，仅给 spec + commit 范围 diff）

评审给出 1 Critical / 2 Important / 11 Minor，并做了 4 个变异验证（两红两绿）。三条主要问题我逐条实机复现确认后处置。

### 已采纳并修复

| 编号 | 问题 | 亲自复现的证据 | 处置 |
|---|---|---|---|
| **C-1** | 覆盖层 `inset:0` + `overflow:hidden`，在分栏模式（容器自身滚动）下只有一屏高且随内容滚走，第一屏之外的色带**全部被裁掉、永不绘制** | 容器 clientHeight 652 / scrollHeight 17655，覆盖层 rect 高度仅 652；色带 `top` 16845px。`overflow:hidden` 时截图无色带，改 `visible` 后立刻出现 | 删掉 `overflow`，改 `top/left:0` 并在每次 `paint()` 按 `scrollWidth/scrollHeight` 撑满内容区。原 S3 之所以通过，是因为只滚了 250px（仍在一屏内） |
| **I-1** | 「垂直重叠即同行」会把高公式跨越的多行并成一簇——正是本 spec 的目标场景 | 实测行内 `\det\begin{pmatrix}…` 在 28px 行高下高 **81px**；全页 8 段含此类公式，最坏一段**视觉 6 行只聚成 2 簇**，最大簇跨 70px | `groupRectsIntoLines(lineHeight, rects)` 改为**按矩形中点归行**（容差 0.6 行高）。中点不受矩形高度影响：公式与同行文字对齐同一行盒，与邻行相差约一个行高 |
| **I-2** | 色带画在文字下方，被正文里带背景的元素挡住（`[&>pre]`、`[&_code]`、`[&_.callout]`、`[&_th]` 都有背景色） | 给高亮文字加灰底探针后，该段色带**完全消失**（截图对照） | 覆盖层移到正文**之上**（容器最后一个子节点、不设 z-index），色带改半透明（浅 0.45 / 暗 0.55）。不用 blend mode：multiply 暗色压黑、screen 浅色发白，明暗各需一套 |
| M-1 | `toContainerCoords` 用 border box 原点，而覆盖层 `inset:0` 原点是 padding box | — | 增 `border` 参数，减去 `clientTop/clientLeft` |
| M-2 | 带 `scale` 的祖先会双重缩放且不触发 `ResizeObserver` | — | 在 `toContainerCoords` 注释写明不支持（当前正文祖先链无 scale） |
| M-3 | 隐藏子树判据写了两份且口径不同（`className` 字符串 vs `classList`，对 SVG 行为相反） | — | 导出 `isHiddenTextSubtree`，`visibleTextNodes` 复用同一函数 |
| M-5 | 1×1 的隐藏 MathML 矩形不被过滤，会拉宽行包络甚至画出 1px 假色带 | — | 过滤宽或高 < 2px 的矩形 |
| M-6 | 内层横向滚动器（代码块 / 宽表格 / `katex-display`）横滚时文字移动，既无 mutation 也无 resize | — | 容器上加捕获阶段 `scroll` 监听 |
| M-8 | 两条高亮重叠时命中数组序第一条，而视觉可见的是最后绘制那条 | — | `hitBand` 倒序扫描 |
| M-9 | `colorOf` 对每条色带再 `find` 一遍，且失配静默回落 `'orange'` | — | `PlacedBand` 直接带 `color` |
| M-11 | 行高取顶层块，callout / 表格单元格内会算错 | — | 改取起点最近的**块级**祖先。**注意不能取「最近元素」**——公式内部 span 是 KaTeX 的 1.2 倍行高，实测色带偏矮到 21px（我按评审原文改后立刻实机复现了这个回归，已补变异验证过的用例锁住） |
| M-12 | 正文 `z-[1]` 建栈上下文，把 `wiki-link` hover peek 的 `z-tooltip` 封在里面 | — | 由 I-2 的修法自动解决：正文不再需要 z-index |
| M-13 | 测试改写 `Range.prototype` / `Element.prototype` 却从不还原 | — | `afterEach` 还原全部四处 |

### 评审未提、我自查发现的缺陷（更严重）

**`{...domRect}` 拿不到 DOMRect 的属性** —— 重构聚类函数时我用了展开运算符，而 `DOMRect` 的 `left/top/width/height` 是**原型上的 getter**，不是自有属性。结果色带 `left`/`width` 变成 NaN、宽度归零，实机**整条高亮不可见**。单测用对象字面量当替身，完全测不出来。已补一条属性定义在原型上的替身用例（变异验证必红），并在实现里注释「不能用展开」。这是「测试替身与真实对象行为不同」的典型陷阱。

### 技术性异议（不采纳）

- **M-7**（`use-text-selection` 的 `text` 仍用 `sel.toString()`，Ask AI 与深入解释卡片的选区文本仍含 KaTeX 隐藏文本）：不在本轮改。`text` 同时服务**跨块**选区，而可见投影是按「块」定义的，跨块需要改按公共祖先计算并配套测试，属另一个需求。已收窄 spec O6 的措辞并在此备案。
- **M-10**（`border-radius: 2px` 与「不做圆角」冲突）：保留圆角，改「不做」措辞。2px 是抗锯齿级的，视觉上更接近马克笔。
- **色带端点包含**（上一轮 M-1 的延续）：仍不排除端点，理由见 `highlights-layer.tsx` 注释。

### 记录不改

- **M-4 / M-12 的已核查部分**：除 `.katex-mathml` 外无遗漏的隐藏文本；mermaid 全屏预览与深入解释卡片都 portal 到 body，不受栈上下文影响；容器上的 `relative` 是必需的（`container-type: inline-size` 单独不建立绝对定位包含块）。
- **巨型行内公式的等高色带**：3 行高的行内公式（如 `\det\begin{pmatrix}` 的 3×3 矩阵）按样式 A 只会得到一条 26px 的色带，视觉上是「一条线穿过矩阵中部」。这是 O2「每行一条、等高」的直接后果，非缺陷；此类公式本应写成 display 公式。若要改成「按内容盒贴合」，即回到当初被否决的样式 B。

### 补测的零覆盖路径（评审变异发现）

| 路径 | 新增用例 | 变异验证 |
|---|---|---|
| 分栏模式坐标系（C-1 所在路径） | 容器 `scrollTop=900` 下色带内容坐标与覆盖层尺寸 | 恢复 `inset:0`+`overflow:hidden` → **必红** |
| 命中判定的滚动量 | 同上场景点击色带弹编辑态 | 去掉 `scrollLeft/scrollTop` → **必红** |
| 重画不自触发（死循环守卫） | 一次真实 mutation 后重画次数收敛 | — |
| 卸载清理 | `unmount` 后无 `[data-highlight-overlay]` 残留 | — |
| 行高来源 | 起点在行内元素内时取块级祖先行高 | 退回「最近元素」→ **必红** |
| DOMRect 形状 | 属性在原型上的矩形仍算出正确包络 | 恢复 `{...r}` → **必红** |

### 修复后复验

`npm run lint` 无 error、`tsc --noEmit` 干净、全量 **352 文件 / 3180 用例通过**。实机：I-2 灰底探针处色带贯通；I-1 高公式段落色带只画在公式所在行且高 26px 与正文一致；两条色带高度统一。

## 八、色带混合方式的两次修正（Nick 实机反馈）

O3 把覆盖层移到文字之上后，混合方式改过两轮：

1. **半透明实色（alpha 0.45 / 0.55）** —— Nick 反馈「高亮会遮挡原本的文字，导致文本颜色也受影响」。半透明层无论多淡都会给文字蒙一层色。
2. **`multiply` / `screen`** —— 浅色下 multiply 表现良好（深色文字乘浅色带仍是深色），但暗色下 screen 把文字和底**一起**提亮，对比度被压缩，实测文字几乎看不见。
3. **`darken`（浅）/ `lighten`（暗）** —— 最终方案。逐通道取极值，文字颜色**完全不参与运算**：
   - 浅色：深色文字的每个通道都比色带暗 → `darken` 原样保留文字；白底被换成色带色。
   - 暗色：浅色文字的每个通道都比色带亮 → `lighten` 原样保留文字；深底被换成色带色。

实机复验（浅 / 暗各一张截图）：文字颜色与未高亮处完全一致；色带在带背景的元素上仍连续可见（灰底探针处呈灰×橙的略深色）。
