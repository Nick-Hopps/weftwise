# 图位与核查过的位图：writer 逐处决定配图，生图与核查作为公共能力

日期：2026-12-01 · 状态：已批（2026-12-01，第二稿；图位四个键、每页 10 张、单次任务 30 次生图尝试、入库转 WebP 均已确认） · 前置：`2fb3b850`（`@ai-sdk/deepseek` 1.0.71）

## 修订记录

- **第一稿（2026-12-01）已否决**，两处设计作废：
  1. *planner 给页面分 `text` / `mixed` / `visual` 三档并按档设图位上限*。强制分档丢失灵活性：被判为 `text` 的页面（如历史类）同样可能需要多张图。
  2. *去掉 enricher 的生图工具，另加一个只属于 ingest 的填图步骤*。enricher 由 ingest 与 re-enrich 共用，生图与核查应作为公共能力提供，不能从公共阶段里拿掉。
- **第二稿**：plan 阶段不判断配图，由 writer 逐处决定；「生成 → 核查 → 重画」做成生图服务层的公共能力，两个调用方都在共用的 enrich 阶段里。
- **T9 后修订（2026-12-01，Nick 确认）**：首轮验收吉他页 4 个图位全部退化，对照实验表明主因是 writer 写的规格太密。writer（v11 / section v5）与 enricher（v14）的规格加密度规则：每图 ≤5 条（底图占 1 条）、一图一事约 6 个标记以内、只用短标签且不在标签里放括号注释或说明句、解释回到正文、只画讲解需要的范围；核查放宽一处：全角/半角标点与各种短横线视为同一字符。
- **第二稿修订（2026-12-01）**：图位增加 `style` 键（`diagram` / `illustration`），用来切换生图的包装语；先做了外观类实测（T0b）。实测同时表明核查不需要按类型分两套，定稿为一套合并判据。

## 目的

让采集出来的页面在「该用图的地方有图、图是对的」，同时不让图泛滥。

触发：`/wiki/guitar-fretboard-and-octaves` 里凡是涉及指板位置的地方都是等宽文字块在模拟琴弦，全页 19 块；唯一一张位图还是错的。

## 现状

- **writer 没有出图手段**。skill 规定 `diagram` = 用文字铺垫视觉直觉、图由后续阶段画，并禁止写 callout。它只能用 ```` ```text ```` 模拟：这页 19 块，吉他主题 11 页共 135 块，其余四个主题合计 29 块。
- **enricher 换不掉这些块**。它是唯一能生位图的阶段，但必须逐字保留正文、只能在块之间插 callout；加上「至少调一次」「已有图就别重复」两条规则，每页收敛到 0–1 张（吉他主题 11 页共 2 张）。
- **位图没人核查**。那张错图画了 7 根弦、弦标签错乱、二弦 8 品标成 C；三个 verifier skill 都不看图片。
- **生图提示词欠规格**。`image-generate.ts::buildPrompt` 的包装语要求不出现「invented labels」，enricher skill 又要求只给「concise visual request」，对需要精确标注的图是反向约束。
- **生图函数已是公共层**。`generateImageAsset` 被三处调用：enricher 的 `image.generate` 工具、卡片例图、选区配图。
- **enrich 阶段由两条流水线共用**。ingest 是「writer → enricher → verify」，re-enrich 是「`reenrich-supplement` 补正文 → enricher → verify」；两边的 enricher 步骤是同一个 skill、同一组护栏。re-enrich 没有 planner；supplement 只许增不许删（结果须是原文的严格超集，有护栏）。

## 决策（盘问结论）

1. **媒介**：位图 + 细化提示词。不做领域专用的确定性渲染器——本项目是通用 wiki，每个领域写一种渲染块不可持续。（指板 SVG 渲染原型做过并验证可行，因此条弃用。）
2. **谁决定配图**：writer，在写到具体内容时逐处决定。plan 阶段不判断——planner 手里只有抽象的页面划分，只有 writer 接触具体内容，才知道哪里需要图。planner 的输出不加任何配图字段。
3. **writer 怎么表达**：在正文该出图的位置留一个「图位」，内容是逐项规格；同时禁止用文字块模拟空间结构。
4. **公共能力**：「生成 → 核查 → 不合格重画」放在生图服务层。
5. **两个调用方，都在共用的 enrich 阶段里**：
   - enrich 阶段开头，代码把正文里的图位填好，规格原样送进公共能力。
   - enricher 保留生图工具，工具契约改成必须给逐项规格，内部走同一个公共能力；用来补 writer 没留图位、但它判断确实缺图的地方。
6. **核查**：每张图由能看图的模型对照规格逐项核对，不合格重画，最多重画 2 次。核查模型用 `gpt-6.2-sol`。
7. **三次都不合格**：图位退化成文字说明，规格以文字形式留在原位，任务事件里记一条警告。
8. **存量页**：允许把已有的文字模拟块换成图位，放在第二步做。
9. **成功标准**：逐张人工复核（见「成功标准」）。

## 设计

### 公共能力：核查过的图

生图服务层新增一个函数，建在 `generateImageAsset` 之上：

- **输入**：图注、逐项规格（字符串数组）、可选的图类型（`diagram` / `illustration`，缺省 `diagram`）、可选的宽高比。
- **过程**：生成 → 核查 → 不合格则重画，最多共 3 张。重画时把上一张未满足的条目附在规格后面。
- **输出**：通过时返回图片资产与地址；全部不合格时返回失败与未满足的条目。不抛错。

`generateImageAsset` 本身不改。卡片例图、选区配图继续直接调它，行为与提示词不变；以后想给它们加核查，接上这个函数即可。

生图用独立的包装语，不动现有 `buildPrompt`。按图类型分两份，全文见「T0 实测」「T0b 实测」：

- `diagram`：线条示意图。准确优先于美观；严格按规格画，不添加规格没列的元素；「位于某格或某区域内」的元素必须明确落在内部，不得压在边界线上；文字逐字照写；白底、无标题、无水印。
- `illustration`：表现外观的插画。对象要画得准确、易辨认；不添加规格没列的对象、人物、符号；数量与左右上下的排布必须与规格一致，且每个被计数的部分都要看得见；除非条目给出带引号的文字，否则不出现任何文字。

### 核查

- 新路由 `ingest:image-check`（命名跟随已被三处共用的 `ingest:image`），**必须显式配置**，不继承 `defaults`；本机配 `openai` / `gpt-6.2-sol`。
- 输入：规格 + 图片。输出（结构化）：每条规格一项 `{ index, satisfied, note }`，外加总判定。全部满足才算通过。
- **一套判据，不按图类型区分**。实测一份合并的提问在示意图和插画上都不放行错图、也不误拒（见「T0b 实测」），所以 `style` 只影响生图，不影响核查。
- 提问要点：对象必须是条目所说的东西；「恰好 N 个」按可见数量判，被遮挡数不清算不满足；落在某格内要求中心明确在格内，压线算不满足；在某条线上只要求线穿过元素本体；左右上下与顺序必须一致；带引号的文字逐字核对；条目说「没有」的东西只要出现就算不满足；不因画风、细节多少、未被禁止的背景而判不满足。
- 核查调用自身出错（网络、解析失败）重试 1 次，仍失败按「未通过」处理。
- 路由未配置时，公共能力直接返回失败并说明原因。宁可没图，也不放没核查过的图。

显式配置这一条来自今天踩到的坑：旧版 `@ai-sdk/deepseek` 会把图片静默丢掉，模型照着提示词里的描述回答「相符」。继承默认路由等于把核查交给一个不确定能不能看图的模型。

### 调用方一：图位（writer 写，代码填）

图位是一个围栏块，语言标记 `figure`：

````markdown
```figure
caption: 八度形状：跨两弦加两品，跨越第三、二弦时加三品
why: 三个位置的相对关系要同时看到，文字只能逐个描述
style: diagram
aspect: 16:9
---
- 一张横向的吉他指板示意图，显示 1–8 品，左端是琴枕。
- 6 根弦，自上而下标注「1弦」到「6弦」。
- 三个实心圆点，圆点内写「C」：5 弦 3 品、3 弦 5 品、1 弦 8 品。
- 箭头从 5 弦 3 品指向 3 弦 5 品，旁边写「跨两弦 +2品」。
- 箭头从 3 弦 5 品指向 1 弦 8 品，旁边写「跨两弦 +3品」。
```
````

- `caption` 必填：一句话图注，同时用作图片 alt。
- `why` 必填：一句话说明这里为什么文字或表格讲不清。它不进入页面，也不发给生图或核查模型；它会随该图位写进任务事件，供事后查看「这张图 writer 给的理由是什么」。它能否让 writer 更克制没有验证过（模型总能填出一句理由），所以它的确定用途只有可查这一条。
- `style` 可选：`diagram`（缺省）或 `illustration`。位置、数量、文字要精确的示意图用前者；要让读者看到某样东西长什么样（器物、建筑、实物、渲染效果对比）用后者。
- `aspect` 可选：取值同 `ImageGenerateInputSchema.aspectRatio`，缺省 `4:3`。
- `---` 之后是逐项规格：Markdown 列表，每条是一件可以对着图核对的事实。

键只有这四个。评估过但没有加的：对应哪个难点（图位填完就被替换，键留不下来）、单独的替代文本（图注已用作 alt）、图中必须出现的文字清单（条目里带引号的文字已被逐字核查）、不要画什么（包装语已要求不添加规格以外的元素）、供正文引用的编号（图就在引用它的那段话后面）。

writer 的判据与写法（写进 skill）：

- **什么时候留图位**：读者需要看见空间结构、位置关系或外观才能理解，而文字或表格讲不清。数量由内容决定，没有按页面类型的配额。
- **不许做的**：用代码块或字符画模拟空间结构。
- **不受限制的**：并列数据（如「6 弦 E → 5 弦 A：5 个半音」）继续用表格或列表；流程、关系、公式留给 enricher 的 Mermaid / KaTeX。
- **规格怎么写**：用页面的语言，保证规格本身可读——它在核查失败时会原样变成正文；只写「图里有什么、在哪、标什么字」，不写画风；位置用明确的序号或坐标；图中要出现的文字逐字给出。
- **只写理解所必需的事实**：不是必需的数量不要写死。T0b 里「分成两到三个色阶」这一条让三张正确的图全部被拒——图是三个色阶加一块高光，核查按字面数出了四个区域；改成「分成几个界线清晰的色阶」后全部通过。
- **不为精确的地理形状留图位**：疆域、海岸线这类形状生图模型画不准，核查也无从逐项对照。
- 难点的 `explainForms` 含 `diagram` 时，按上面的判据决定用图位还是文字铺垫。

涉及的 skill：

- `ingest-writer`、`ingest-writer-section`：新增图位规则。深挖页由各节的 writer 自己判断。
- `ingest-writer-outline`：不指派图位。它和 planner 一样只有抽象安排。
- `ingest-planner`：不改。

更新已有页时，writer 合并正文须保留页面已有的图片 callout。`off`（纯忠实）档不留图位：该档本来就不产出任何 callout，也没有 enrich 阶段。

**填图**：enricher 步骤开头的一道确定性前置处理，ingest 与 re-enrich 的 enricher 步骤都打开它（与 `calloutGuards` 同一范式：由流水线声明哪个步骤带哪道处理）。

1. 解析正文里的 `figure` 围栏块。
2. 每个图位调用公共能力；同一页并行，上限 3。
3. 通过：图位替换为带图的 callout，图片资产暂存进当前 changeset（沿用现有 `assetFor` 机制）。
4. 失败：图位替换为文字说明，未通过的图片不进 changeset。

处理完的正文再交给 enricher，它看到的已经是普通的 `[!diagram]` callout，逐字约束不用改。

通过后的形态：

```markdown
> [!diagram] 📊 八度形状：跨两弦加两品，跨越第三、二弦时加三品
> ![八度形状：跨两弦加两品，跨越第三、二弦时加三品](/api/assets/<subject>/<uuid>.png)
```

退化后的形态：

```markdown
> [!diagram] 📊 八度形状：跨两弦加两品，跨越第三、二弦时加三品
> - 一张横向的吉他指板示意图，显示 1–8 品，左端是琴枕。
> - 6 根弦，自上而下标注「1弦」到「6弦」。
> - …
```

callout 标题直接用 `caption`，不需要按 wiki 语言翻译固定文案。

### 调用方二：enricher 的生图工具

- `image.generate` 保留，ingest 与 re-enrich 里都可用。
- **入参契约改变**：从「一句请求 + alt」改为「图注 + 逐项规格 + 可选图类型 + 可选宽高比」，写法要求与图位的规格相同。
- 工具内部调用公共能力。通过则返回图片地址；失败则返回失败结果（附未满足的条目），不抛错。
- enricher skill 相应修改：
  - 删掉「只给 concise visual request」。
  - 原规则「必须至少调一次」改为：稿子里已有覆盖该内容的图（含图位填出来的图或退化后的文字说明）就不再生成；确实缺图时才调用。
  - 工具返回失败时不插入图片 callout。enricher 补的图是锦上添花，正文本身已经讲过这部分内容。
  - Mermaid / KaTeX 的用法不变。

### 安全上限

只为防止成本失控，与页面类型无关：

- 每页位图至多 10 张。图位优先占用：超出的图位按出现顺序保留前 10 个，其余直接退化成文字说明（不生成），并记事件。
- enricher 每页至多调用生图工具 10 次，且它补的图不得让页面位图总数超过 10 张；额度用完后工具直接返回失败。
- **单次任务至多 30 次生图尝试**。每页的上限只管最终留下几张，不管试了多少次；重画也计数。图位与 enricher 工具共用这一个计数，用完后剩余的图位直接退化成文字说明、工具直接返回失败，并记事件。需要这条是因为图片通道不返回用量，现有的任务预算看不到生图开销。

### 入库格式

通过核查的图片入库前统一转成 WebP（有损，质量 90）。

- 生图通道返回的是 PNG，示意图每张约 1MB、插画 2–2.5MB，一页 10 张就是 10–25MB 进 vault 的 git 历史。通道不理会输出格式参数（实测 `png` / `webp` / `jpeg` 三种设置返回的都是约 2MB 的 PNG），只能本地转码。
- 实测同一张图转 WebP（质量 85）后：插画 2.05MB → 166KB，示意图 1.03MB → 38KB。
- 转码与核查前的缩图都用 `sharp`，为此把它加为正式依赖。此前它不在 `package.json` 里，只是被别的包带进了主仓库的 `node_modules`，全新安装的环境里没有。
- 核查看的是缩小后的 JPEG（长边 1024），入库的是从原始 PNG 转出的 WebP，两者互不影响。
- 卡片例图、选区配图不走这条路，仍按原样入库。

### 兜底

任何没被填上的图位，在落库前都由代码确定性地退化成文字说明。原始的 `figure` 围栏块不得进入 vault。

### 事件与用量

- 任务事件新增 `ingest:figure`：生成、核查未通过（附未满足条目）、通过、退化。每个图位的事件都带上它的 `caption`、`style` 和 `why`；因超出上限而直接退化的图位同样记录。
- 用量分别记在 `ingest:image` 与 `ingest:image-check`；token 计入本次任务预算。

### 配置与文档同步

- `llm-config.example.json` 增加 `ingest:image-check`；`src/server/llm/CLAUDE.md` 的 task 表、`src/server/agents/CLAUDE.md`、`CHANGELOG.md` 同步。
- 三个 skill 版本各 +1（writer、writer-section、enricher），改动前哈希登记进 `BUILTIN_UPGRADE_HASHES`，以升级用户 vault 里的副本。
- 本机 `llm-config.json`（不入库）在合并时手工加路由，并重启 worker。

## 约束

- 图位的解析、替换、退化是纯函数，不依赖模型，可单测。
- enricher 的逐字约束与 callout 护栏不放宽。
- 卡片例图、选区配图的行为与提示词不变。
- 一张图未通过核查，不得出现在页面上，其资产也不得进入 vault。
- 单个图位或单次工具调用失败只影响它自己，不让整页或整单失败。

## 成功标准

**自动检查**：`npx vitest run` / `tsc --noEmit` / `next lint` 全过。单测覆盖：图位解析与两种替换形态、安全上限、公共能力的「通过 / 重画后通过 / 三次全败 / 核查报错 / 未配置核查路由」五条路径、工具新契约、落库前兜底。

**真实验收**（克隆环境，不写真实 vault），逐张人工复核：

1. **吉他指板资料采集一次**：页面里不再有模拟空间结构的文字块（逐块人工判断；表格、列表不算）。
2. **一份偏文字的资料（历史类）采集一次**：逐张人工判断每张图是否必要（去掉它读者会不会损失理解）。不设数量要求。
3. **以上两次的所有图**：页面上每张图都通过了核查，没通过的都退化成了文字说明；再逐张人工对照规格，**核查放行的图里错图为 0**。
4. **对一页存量页跑一次 re-enrich**：enricher 新增的图有核查记录，证明公共能力在两条流水线里都生效。

第 3 项不达标就回去改核查的提问方式，不算完成。

## 不做

- 领域专用渲染器或结构化图块。
- plan 阶段的任何配图判断。
- 存量页里已有文字模拟块的替换（第二步）。
- 给卡片例图、选区配图加核查。
- 位图跟随明暗主题、透明底。
- 把图位规格保留在页面里供日后重新生成。
- 多图候选择优（`n > 1`）、图生图。
- verifier 核查图片内容。

## 第二步（另起 spec）

`reenrich-supplement` 允许留图位，并允许把模拟空间结构的文字块替换成图位，条件是块里的事实全部出现在图位规格里；相应放宽「只增不减」护栏。

填图的前置处理在第一步就已经挂在 re-enrich 的 enricher 步骤上，第二步不需要再动流水线。第一稿里「存量页需要一个页面级定性的来源」这个问题，随着三档定性作废已不存在。

## 风险与未验证项

- **核查的样本仍然有限**。两次实测共 32 张、六个题材：示意图是指板、棋盘、时间轴，外观类是青铜鼎、木塔、着色对比。多对象的复杂场景没有测；每张图在每套判据下只核查了一次，没有测同一张图多次核查的稳定性。
- **外观是否符合事实没有人把关**。核查只对照规格条目；器物纹饰、建筑形制这类细节是否符合史实取决于生图模型。
- **规格写得过细会让正确的图被拒**。见 T0b 的色阶一例；靠 writer 规则里「只写理解所必需的事实」来约束，没有代码能兜住。
- **「不得压在边界线上」这句包装语是否有效无法下结论**。T0 的 4 张指板图没有再出现圆点压品丝（此前是 3/10），样本太小。
- **writer 自行判断会不会留太多或太少图位**没测过。控制手段是判据、`why` 和安全上限；验收第 1、2 项就是在查这一点。
- **续传时的重复生图**。填图发生在 enricher 步骤内部，若 enricher 在填图之后失败，续传会重新生图。需要给填图结果单独做检查点；资产的恢复方式沿用 enricher 现有机制，plan 阶段先确认该机制。
- **未配置核查路由的安装会失去位图**。这是「宁可没图」的直接后果，示例配置里会带上该路由。
- **耗时**：每张图生成约 20–30 秒，并行 3 时变成 35–44 秒；核查在真实位图上是 6–24 秒（多数在 10 秒内），不是合成图测出的 3–4 秒。一页 6 个图位在并行 3 的情况下约增加 2 分钟。
- **并发**：同一份核查提问、不同图片，3 路并发连发两批共 6 次，openai 代理全部正常返回，没有触发它的流量风控。更高的并发没有测。
- **enricher 的开销会放大**：它走的 Google 代理每一步多计约 7500 个输入 token，生图调用越多这笔开销越大。

## T0 实测：真实位图上的包装语与核查（2026-12-01）

**样本**：三份逐项规格（吉他指板八度形状、井字棋局面、秦到唐的朝代时间轴），用下面的图位包装语经 `ingest:image`（`gpt-image-2.6-flare`，medium）各生成 4 张；另用 6 份故意改错的规格各生成 1 张作反例（圆点压品丝、圆点错弦、棋子错格、底部文字不同、年份不同、朝代顺序对调）。共 18 张，每张都对照**原始规格**人工标注，指板组另用像素测量核对圆点所在品格。

**生成质量**（12 张正常图，人工标注）：井字棋 4/4、时间轴 4/4、指板 3/4。指板错的那张把弦画成了行，标签和圆点都落在线与线之间。

**核查**（`gpt-6.2-sol`，通用提问，不含任何题材说明，每张一次）：

| 轮次 | 放行的错图 | 误拒的对图 | 每张耗时 | 说明 |
|---|---|---|---|---|
| 第一轮 | 0 / 7 | 2 / 11 | 19–50 秒 | 误拒的两张都是指板图：核查要求圆心正好在弦线上 |
| 第二轮（定稿） | 0 / 7 | 0 / 11 | 6–24 秒，18 张里 14 张在 12 秒内 | 「在线上」放宽为线穿过元素本体即可；图片缩到长边 1024 再发送；只描述未满足的条目 |

第二轮输入约 1400–1800 token，输出约 160–480 token。

**定稿的图位包装语**（规格条目按序号接在后面）：

```text
Draw one clean, flat, technical diagram for a textbook. Accuracy matters more than style.
Follow the specification below exactly. Every numbered item is a requirement. Do not add any element, label or decoration that the specification does not list.
An element described as being inside a cell, space or region must sit clearly inside it, never on a boundary line between two cells.
Render every quoted text string exactly as written, character for character.
White background, dark lines, no title, no caption, no watermark.

Subject (context only, do not render this sentence): <caption>
Specification:
1. …
```

第二轮用的核查提问只含位置、数量、文字三类判据；它已被「T0b 实测」里的合并判据取代，定稿全文见那一节。

输出结构：`{ items: [{ index, satisfied, note }], extras: string[], pass }`。代码侧的通过条件是 `pass` 为真、条目数与规格一致、且每条 `satisfied` 为真。

**由此定下的两个实现细节**：核查前把图片缩到长边 1024 的 JPEG 再发送（落库的仍是原图）；「在线上」用放宽后的判据，否则指板这类图 4 张里只有 1 张能过，三次全败的概率约四成。

## T0b 实测：外观类位图与合并判据（2026-12-01）

**样本**：三份外观类规格（西周青铜圆鼎、三层楼阁式木塔、平滑着色与卡通着色的两个球体对比），用下面的插画包装语各生成 3 张；另用 5 份故意改错的规格各生成 1 张作反例（方腹四足的鼎、带人物和文字的鼎、五层的塔、左右对调的球、一红一蓝且都平滑的球）。共 14 张，每张对照**原始规格**人工标注。

**生成质量**：9 张正常图人工标注全部符合规格，三足、双耳、三层、檐角、塔刹这些可数的特征都画对了。

**核查**（`gpt-6.2-sol`，每张一次，图片缩到长边 1024）：

| 判据 | 样本 | 放行的错图 | 误拒的对图 | 说明 |
|---|---|---|---|---|
| 外观类专用判据 | T0b 14 张 | 0 / 5 | 3 / 9 | 误拒的三张都是着色对比图，原因在规格：「分成两到三个色阶」被按字面数出四个区域 |
| 合并判据（定稿），着色那条规格放宽 | T0b 14 张 | 0 / 5 | 0 / 9 | 耗时中位数 11 秒，最长 27 秒 |
| 合并判据（定稿） | T0 的 18 张示意图 | 0 / 7 | 0 / 11 | 耗时中位数 9 秒，最长 25 秒 |

合并判据在两类图上共 32 张与人工标注全部一致，所以核查只用一套提问，`style` 只切换生图的包装语。

**定稿的插画包装语**（`style: illustration`；规格条目按序号接在后面）：

```text
Create one clear educational illustration for a textbook. It shows what something looks like, so the depicted objects must be accurate and easy to read; keep the picture uncluttered.
Follow the specification below exactly. Every numbered item is a requirement about what must be visible. Do not add objects, people, symbols or decoration that the specification does not list.
Counts and left/right or above/below arrangements stated in the specification must be exactly as written, and every counted part must be clearly visible.
Do not render any text, labels, captions or watermarks unless an item gives a quoted string to show.

Subject (context only, do not render this sentence): <caption>
Specification:
1. …
```

**定稿的核查提问**（system；user 消息是带序号的规格加图片；两种图类型共用）：

```text
You verify a generated picture against its specification. You receive the specification as a numbered list and the image.
Look at the image carefully first and work out what it actually shows and where things are. Do NOT assume the image matches the specification.
Then judge EACH numbered item from the image alone:
- Identity: a named object or feature must be clearly visible and must be what the item says it is.
- Count: "exactly N" means exactly N of the named things are visible. If parts are hidden so the count cannot be confirmed, NOT satisfied. Outer borders of a board or grid are not counted as extra items.
- In a cell, space or region: satisfied only if the element's centre is clearly inside that one cell. If the centre sits on a boundary line between two cells, or you cannot tell which cell it is in, NOT satisfied.
- On a line: satisfied if that line passes through the body of the element; its centre does not have to be exactly on the line. If the element lies wholly between two lines, NOT satisfied.
- Arrangement: left/right, above/below, order and similar relations must match the item.
- Text: every quoted string must appear exactly as written. Missing, extra or wrong characters mean NOT satisfied.
- Attributes such as colour, material, shape and lighting must match in substance.
- Absence: an item saying something is not present (people, text, outlines, other items) is NOT satisfied if that thing is visible anywhere.
- Do not fail an item over drawing or artistic style, level of detail, small spacing differences, cells that are only slightly unequal, or background scenery that the specification does not forbid.
For each item: satisfied true/false; note = what you actually see when NOT satisfied, otherwise an empty string.
extras: prominent objects, people or text that add content the specification does not contain. Borders, label boxes, leader lines and neutral background scenery are not extras.
pass is true only if every item is satisfied.
```

**局限**：外观类只测了三个题材，对象都比较简单、特征可数。多对象的复杂场景没有测。核查只对照规格条目，不判断样子是否符合史实——比如鼎的纹饰是不是西周的样式，取决于生图模型，没有任何一步在把关。

## 实测记录（2026-12-01，写 spec 之前）

位图生成，`gpt-image-2.6-flare`，同一份逐项规格（八度形状图），medium / high 各 5 张，圆点位置用像素测量判定：

| 检查项 | 结果 |
|---|---|
| 6 根弦、弦标签顺序、品位数字、箭头与中文标注、无多余元素 | 10/10 |
| 3 个圆点都落在正确品格内 | 7/10（失败 3 张都是圆点压在品丝上） |

medium 与 high 看不出差别（3/5 对 4/5）。

看图核查，5 张位置已知的合成指板图（2 张正确、1 张压线、1 张错弦、1 张错品），各跑一次：

| 模型 | 判定正确 | 每次耗时 | 备注 |
|---|---|---|---|
| `gpt-6.2-sol` | 5/5 | 3–4 秒 | 约 1100 输入 token |
| `gpt-6.2-astra` | 5/5 | 3–8 秒 | |
| `gemini-4-neon` | 4/4 | 10–30 秒 | 压线那张代理 524，未测到 |
| `deepseek-flash`（直连 API） | 4/5，放大输出预算后 5/5 | 15–105 秒 | 推理 2.4k–10.5k token |

## T9 验收记录（2026-12-01，进行中，未达标）

克隆环境（vault 与数据库副本），worktree 代码，`ingest:image-check` 配 `gpt-6.2-sol`。三份 skill 副本按哈希升级到 writer v10 / section v4 / enricher v13。

| 项 | 结果 |
|---|---|
| 1. 吉他页不再有字符画模拟的空间结构 | 通过：3 页 ```` ```text ```` 块数 0 |
| 2. 历史页每张图是否必要 | 历史页（古代波斯政府）没有图位，enricher 只加了一张 Mermaid 行省分工图；无位图可判 |
| 3. 核查放行的图里错图为 0 | 字面通过，但 **4 个图位全部三次不合格、退化为文字说明**，页面零张图 |
| 4. re-enrich 走核查 | 未验证到：`unity-render-pipeline-selection` 的 enricher 只加了 Mermaid，没有调用生图工具 |

吉他采集第一次失败：一个 writer 调用（`gemini-4-neon`，Google 代理）6.5 分钟后返回 0 token 空结果，`assembleWriterPage` 抛「empty body」整单失败；重试成功，未复现。

**图位全部不合格的原因**（12 次核查）：生图真画错（圆点错一品、压品丝、多出未编号的品格列）；标点不一致（全角/半角括号、连字符/短横线）；writer 写的规格远比 T0 密——每张 4–7 条、带标注的点与箭头、标签里塞长注释（如「+3品（跨G–B补偿+1品）」）。

**对照实验**：这 4 个真实规格 vs 人工精简版（只留必需的点、短标签、去掉注释与次要元素），各独立生成 3 张，分别用当前核查与「忽略全角半角/短横线差异」的核查判定：

| 规格 | 当前核查通过 | 标点宽容核查通过 |
|---|---|---|
| writer 原始规格 | 0 / 12 | 0 / 12 |
| 精简版规格 | 3 / 12 | 4 / 12 |

精简版按图分：G 八度指型 3/3、A 两条路线 1/3、单弦音名 0/3、C→D 平移 0/3。被放行的 4 张人工逐张核对全部正确。精简版剩下的不合格多数是生图把「弦」画成了格带（标签和圆点落在两条线之间），以及圆点错一品——属于真错误。

### 第二轮（加规格密度规则与标点宽容后）

| 项 | 结果 |
|---|---|
| 1. 吉他页不再有字符画模拟的空间结构 | 通过：3 页 0 块 |
| 2. 历史页每张图是否必要 | 同第一轮：无图位，一张 Mermaid |
| 3. 核查放行的图里错图为 0 | 通过：吉他页 4 个图位放行 1 张（G 八度指型，首张即过），人工核对正确；另 3 个三次不合格退化 |
| 4. re-enrich 走核查 | 通过：`music-theory-guitar/intervals-on-guitar` 的 enricher 调用生图工具，前两张被拒（弦画成格带、圆点错格），第三张放行，人工核对音名与位置全部正确；事件 `source: enricher-tool` |

writer 本轮按密度规则写规格（每图 3–5 条、短标签、无括号注释），但精简规格的单张通过率本就约三分之一，吉他类密集指板图每页大约能出一张。

吉他采集本轮又因 Google 代理失败一次（enricher「Upstream rejected the request」）；重试后填图结果从 `figure-page` 检查点恢复，`ingest:figure` 事件数不变（13），确认续传不重复生图。第二轮吉他页正文为繁体中文（第一轮简体，资料相同），原因未查，判断与本改动无关。

## 独立评审处置（2026-12-01）

干净上下文子代理基于本 spec 与 `main...feat/figure-slots` diff 评审。无 Critical。

| # | 级别 | 问题 | 处置 |
|---|---|---|---|
| 1 | Important | 图位前后紧贴正文（无空行）时，替换出的 callout 会把相邻正文当惰性续行并进去 | 已修：`replaceFigureSlots` 在替换文本前后各保证一个空行（已有不补），补测试 |
| 2 | Important | 视觉核查调用的 token 没计入任务预算（spec「事件与用量」要求计入） | 已修：`generateStructuredOutput` 增加 `onUsage`，`createCheckedFigureDeps` 增加 `onCheckUsage`，图位填充与 enricher 工具两处都接到 `chargeTokens`，补测试 |
| 4 | Minor → 按 Important 修 | 未闭合的 `figure` 围栏会把后面整页正文当规格，退化时压平成 bullet，标题与正文丢失 | 已修：解析时检查围栏是否闭合，未闭合记 `unclosed`；退化时保留原文、只把语言标记换成 `text`。升级理由：会造成正文不可逆丢失 |
| 3 | Minor | enricher 每页 10 次调用计数在 callout 护栏重跑时清零；被重跑丢弃的那轮已通过的图会成为无引用资产 | 记录，未修。任务级 30 次额度仍兜底；孤儿资产问题改动前已存在 |
| 5 | Minor | `countRasterImages` 漏数 alt 里含转义 `\]` 的图片，每页上限偏松 | 记录，未修 |
| 6 | Minor | `toCheckImage` 在 try 之外，转码失败会让 `generateCheckedFigure` 抛错（图位路径由 resolver 兜住，enricher 工具路径变成一次工具异常） | 记录，未修 |
| 7 | Minor | 改过 enricher skill 的用户（v9–v12 定制副本不自动升级）会按旧入参调用新工具被 schema 拒绝；版本门仍是 9 | 记录，未修；合并说明里提示 |
| 8 | Minor | 任务级 30 次额度在续传后重置（未持久化） | 记录，未修 |
| 9 | Minor | 提交前兜底发的是 `ingest:warn`，不是带 caption/style/why 的 `ingest:figure`；提示词来源在 `off` 档下没有 FAITHFUL MODE 文案，writer 仍可能留图位，由兜底退化 | 记录，未修 |
| 10 | Minor | `figureCheckVerdict` 不校验 index 是否覆盖全部条目（`[1,1,3]` 全满足会放行） | 记录，未修 |
