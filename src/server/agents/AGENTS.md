[根目录](../../../AGENTS.md) > [src](../../) > [server](../) > **agents**

> 一旦本文件夹内的多 Agent 流水线、Skill 机制、ToolProfile 策略或 builtin 工具成员发生变化，请同步更新本文档。

# `src/server/agents/` — Multi-agent Runtime

## 模块职责

为 Ingest 与 Re-enrich 提供多阶段 Agent 流水线运行时（规划 → 生成 → 增益 → 核查），并为全应用所有 runner（Ingest / Query / Fix / Curate）提供统一的 29 个 builtin 工具注册表、9 个 `ToolProfile` 与 `ToolExecutionPolicy` 权限编译边界。

## 核心约束与边界

- **按页并行**。只有显式声明 `afterEachPage` 且按同一份计划注入本页前稿的步骤可以衔接。每页同时最多一个步骤，所有阶段共用 `maxParallelSubAgents`，优先处理较早阶段。阶段断点与路径认领彼此独立，整组结束才按计划顺序发布最终稿到父 overlay 和 pending。出错停发，等在途工作释放预留。路径处理、写页断点和清理都在释放额度前完成，失败先通知同批再唤醒等待者。取消或失去执行权时拒写。只在同一次采集里复用同参数检索结果，每稿独立补入链接目标。

- **规划与写作衔接**。`agent-loop.ts` 只为采集规划记录本轮成功读到正文的同主题页面标识。`orchestrator.ts` 在单页计划断点的顶层保留可选 `plannerReadSlugs`，不含正文。写作与增强按当前同主题目录过滤，与检索共用 20 个候选名额，不作为核查证据。多页计划按各自的规划理由提取明示内链。标题、摘要、规划理由、前稿分别解析，旧断点无需重跑。
- **写入边界与同阶段冲突**：流水线内 Agent 无任意写盘工具，**跨阶段**（writer → enricher → verifier）产出经编排层组装校验后按 path（last-write-wins）暂存 `ctx.pending`；真正落盘由 service 层经 `runtime/commit-pending.ts::commitPending` 统一走 Saga，builtin registry 不注册通用 commit 或动态 dispatch 工具。**同阶段并发 fanout 内的同 path 冲突严禁按覆盖处理**：`orchestrator.ts` 在复用已读缓存与写入新 stage checkpoint 前均经 `claimedPaths` 检查并认领路径——续传命中缓存冲突时丢弃后到者缓存（`deleteStagePage`）并重新生成；生成落盘冲突时不写后到者且撤销先到者已落盘的 checkpoint，随后统一抛出 `WriterConflictError`，防止冲突页留存检查点导致重试死循环。
- **执行路径分支**：
  - 有 tools + 有 outputSchema → 组合路径（`compile.ts::synthesizeFinishTool` 合成 `finish` 工具捕获结构化输出，如 Planner / Enricher）。采集及 CLI 路径在有效 `finish` 执行后即停止，未捕获时保留步数上限和原修复、恢复逻辑。
  - 无 tools + 有 outputSchema → `streamObject` 聚合路径（含恢复与单次 schema 重试，如 Verifier）；
  - 无 outputSchema → 文本路径（Writer 输出正文文本，经 `assembleWriterPage` 确定性组装 frontmatter/path 并做往返校验；deep create 走 `sectioned-writer.ts` 大纲→逐节生成）。
- **同源写作与增量更新**。内置规划 v9 依据资料和简报确定讲解终点，按页分配共同推导，在理由中写明实际依赖的同主题链接。`ingest-writer` v18 先核对已有稿件，保留独有解释、出处、图注及仍有效的题答。大纲 v11 在章节提要中指定每个公开网址和共用内链的首引章节，在贯穿案例中只写一次跨节所需的精确表达式，提要按名称引用，交给负责章节演算。用现有 `terminology.usage` 标明术语首次出现的章节和白话解释，按节分配依赖与证据。分节 v13 根据导语和全篇提要判断是否贴出网址，不靠前节末尾推断。旧提要无明确分工时，按最早用到该来源的章节处理。分节和单篇写作在讲更新规则时演示首次完整更新，讲指标时止于计算与解释，原始网址逐字保留并减少复写，避免重复推导，同段新链接去重，具体归引先核对已读页面，就近标注原始出处，区分教学输入与报告值，在末步取近似。读表前解释新术语，深度档演示关键校正和参数影响，切换案例时说明输入。汇总值尽量保留复算所需的数据。增强 v22 先检查可补的关键缺步，按阅读次序检查定义，必要时在首次用到术语之前插入背景块。原有练习计入覆盖，题答仍须能从正文推出。新流程图展示关系，已写在正文中的近似结果不重复写进受保护的代码。手改模板仍按原机制保留。
- **授权与脱敏边界**：所有 runner 必须经 `resolveToolProfile` + `ToolExecutionPolicy` 调用 `compileToolSet`；编译器强制过滤 allowlist、校验 `sideEffect` / `subjectId` / `jobCapability`、包装 `allowedPageSlugs` 范围并对审计参数中的正文/diff/patch/metadata 值递归脱敏。Query 永远不持有真实写工具（仅 read/propose/image-insert）。
- **预算与并发预扣**：`budget.ts` 维护 job 级 token 预算与 `reserve` / `settle` 预扣不变式（`tokensUsed + reserved <= maxTokensPerJob`），防止并发 fanout 在记账前击穿上限；`AgentCancelled` 与 `BudgetExceededError` 穿透核查降级链。
- **Skill 播种与升级**：Worker 启动时由 `skills/registry.ts::buildSkillRegistry` 将 `examples/skills/` 播种到 `vault/.llm-wiki/skills/`；仅对 SHA-256 精确命中 `builtin-manifest.ts` 历史原版的文件原子升级，始终保留用户改版，retired ID 永久 tombstone。
- **核查范围**。`ingest-verifier` v11 自检和 `ingest-verifier-triage` v8 筛选共用局部修订，按未舍入的输入复算合计，避免为了凑总数改动已正确舍入的分项。核查各阶段按相同条件核对端点取值与重复断言，受保护原话不改写。只有材料明确反驳转述或给出漏失的条件时才按来源改写。摘录未涉及的兼容细节保留，不能据此视作核实。先核对同一对象、指标、统计方式和条件，再分别核实具体数字与出处。没有对应依据时不把其他项目的结论移到本项。局部恢复时，未改变正文的本地建议不算已采纳，也不占用待查片段。网页核查保留原句并补有效引文仍算采纳。转述需有原文摘录，计算要有文内前提，来源自身的矛盾只可追加解释。筛选先应用合规的本地修改，再检索可定位的疑点。普通页最多 3 个不同查询，深挖页最多 6 个。三种核查模板分别核对已报告的选择与作者动机，示例不能证明动机。`ingest-verifier-apply` v6 仅返回选定原句和该断言对应的网页摘录。服务端从实际命中结果取标题和地址。核对摘录能否定位，事实含义由模型判断。
- **降级与护栏**。检索只接纳链接有效且摘要非空的结果，命中统计、apply 与引用校验使用同一批结果。未配置搜索、零命中或筛选异常时降级自检，自检再失败保留最近有效稿并告警。无法定位或缺乏证据的整组修订不采纳。apply 的模型调用失败仍向上抛出。增强和核查保留原有格式、图片与来源检查。

## 成员清单

### 顶层类型与运行时（`runtime/`）

| 文件 | 职责 |
|------|------|
| `types.ts` | Agent 内部契约（`AgentStep` / `SkillDef` / `ToolDef` / `ToolContext` / `BudgetSnapshot` / `CitedSource`）。单页规划已读候选在检索不可用时仍按预算保留。并行页通过 `AgentContext.assertCanDispatch` 在发新请求前检查同批首错，已发请求仍记用量并保留有效断点 |
| `runtime/ingest-plan.ts` | 新计划落断点前和旧计划恢复前共用页面标识校验。拒绝保留页、非规范或重复 slug，以及任一目录或文件名超过 255 字节的目标。仅当来源允许复用且已有分块摘要时，提示手动重试规划。单网页在重试时会重抓，需明确确认从头采集 |
| `runtime/orchestrator.ts` | 多阶段流水线驱动（`sequence` / `fanout` / `map` / `verify` / `supplement`、checkpoint 续传、读写两端 `claimedPaths` 同路径冲突防死循环失效、跨阶段注入与预算预扣）。采集写作前通过 `beginPages` 登记计划，按轮询间隔复查等待项，优先分配已放行的写作。相关页检索及向量重试共用内容阶段的派发检查。按页选择的分块继承本地跨块范围，不增加发送给模型的字段。分块保存失败时阻止其他分块重试。内容和提前启动的路线摘要互相通报首错。跳过等候同主题同页的项，发出 `ingest:waiting-page`。轮到时读取原文并校验基准，再决定复用或写作。任一阶段缺稿或路径错位时，按依赖关系废弃该页后续稿件和旧核查引用，分批执行也一样。只有最后一组的定稿才通知 `onFinalPage`，按剩余页数保留内容处理名额，最后一页交给收尾。逐节、空稿重试、填图后增强和护栏重写前都重新检查停止信号 |
| `runtime/agent-loop.ts` | 单 Agent 工具循环与结构化/文本调用封装（含 CLI 正文工具裁剪与 `skillTaskKey` 派生）。采集在每次请求和工具轮次前检查取消和批次首错，停止原因不加其他模型的错误标记。API 工具流断开或报错时停止本轮派发，在途工具全部结算后才释放预留。必需步骤立即通知同批停派，`finish` 参数错误仍允许格式重试，核查降级由其自身判断。采集 API 的文本、工具和结构化调用在供应商流报告 `finish` 时立即抵扣共享预算，不等工具结束或 HTTP 连接关闭。每步回调和最终总量只补差额，每次尝试记一笔，不复用同批首错的用量。填图和核查发送前复核本页可用额度。CLI 保持逐步记账 |
| `runtime/budget.ts` | Job 级 token 预算、并发 `reserve`/`settle` 预扣与单实例 step 跟踪。工具循环每步从本页预留和共享额度中抵扣，SDK 每次发送前重新核对。到达步数上限也要先结算，再返回错误 |
| `runtime/errors.ts` | 叶子错误类型 `AgentCancelled`（打破 `provider-registry` ↔ `agent-loop` 循环依赖） |
| `runtime/overlay-vault.ts` | 读写隔离层，快照复制条目映射，未覆盖的页面异步读盘 |
| `runtime/checkpoint.ts` | `loadCheckpoint` 内存索引和 `checkpoints-repo` 双写，支持 chunk/plan/writer/outline/section/figure/enricher/verifier/supplement/cited-sources。`deleteStagePage` 清理同路径冲突。可选 `IngestCheckpoint.pathSummaries` 按 slug 和输入校验值复用排序摘要，不计入 `hasAny` 或进度 |
| `runtime/assemble-writer-page.ts` | Writer 正文文本 → 确定性 frontmatter/path 组装与 parse 往返校验 |
| `runtime/sectioned-writer.ts` | Deep create 页大纲 → 逐节顺序生成 → 确定性拼装与节级 checkpoint 续传 |
| `runtime/merge-update-fidelity.ts` | 增量更新先修复同址损坏的图片引用，再做保真检查。违规重写一次，同样修图。仍违规则保留原稿并追加新内容，仅去掉本次自动恢复且旧稿已有的图片。去重时按 Markdown 的 LF、CRLF 和 CR 行号定位并保留原换行，先处理段落续行再检查列表项，保留引用、列表与自测答案的原有范围 |
| `runtime/figure-slot-resolver.ts` | Enrich 阶段前解析正文 `figure` 图位并并发调用 `generateCheckedFigure` 填图或降级。旧图引用修复后按整份缓存匹配新旧两种文字降级格式，按图位复查是否仍能派发。停派中断的图位不缓存文字降级。旧初稿仅修复同址图片时，同步修复校验值匹配的填图断点。按修后正文和图位顺序重新核对每页 10 张额度，复用通过的额度内附件。超额图位退回文字。仅对同一页和相同附件的原样图块先同步核查及增强断点，仍被引用的附件保留 |
| `runtime/bare-callout-guard.ts` | Enricher 裸 callout 形状护栏（`reconcileBareCallouts` / `finalizeCalloutShape`） |
| `runtime/quiz-separator-guard.ts` | Enricher `[!quiz]` 答案分隔符护栏（违规重写一次 → 仍违规则确定性修复） |
| `runtime/asset-image-guard.ts` | 增量写作与采集旧断点只修复同址的图片残行。增强、核查新产物还会还原被删除的图片块。无法确认原题或插回的图片未解析成图片节点时保留进入该阶段的底稿并告警，核查不记录被弃用版本的引用。编排层在复用下一稿前保存修复结果 |
| `runtime/revision-sources.ts` | 核对增益、补讲与核查改稿的新增外链依据。仅在追加来源时重建页头，正文保留原换行。多页共享网址或多条摘录时 `CitedSource.excerptsByPage` 按页记录归属。核查页重做时撤销其摘录再汇总，旧断点的共有摘录保留至最后一页不再引用 |
| `runtime/verification-excerpts.ts` | 为局部恢复另记公式原值与范围，在去掉分组括号前标记参数周围的排版空白，保留数字分组、文本参数和字面命令。检索与修订共用逐字摘录定位，核对原稿和 Markdown 可见数字的起止位置，识别无前导零的小数、千分位、正负号、比较符、百分号与千分号、字符实体、行内及块级公式和图注中的排版。读数边界、引语和等式按完整 Unicode 码点及共用的数字类别判断，位置仍为 UTF-16 码元。区分紧贴中文的字面强调标记、实际引用以及可见比较符。小数、千分位和百分号两端的字面强调标记不能当作数字边界。比较符与常见 TeX 比较命令沿用 `sources/numeric-boundary.ts`，避免分块后丢失原条件。按节点区分列表标记和块内负号，按原稿的 LF、CRLF 或 CR 定位行首和表格行。整篇按写入侧归一后再解析 Markdown，将显示文字的起止位置映回原稿，避免把公式符号当作列表标记或把注释拆成可引用的数字，常见 TeX 分组、间距、字号和字体命令不隔开符号与数字，颜色与间距参数不能占用数值在原稿中的位置。保留分数与二项式的参数边界。按段落、表格单元格、标题等记录原稿与可见文字的对应区间。Wiki 链接取实际显示的标题或别名，保留文字到原稿的映射。仅命中链接目标、锚点、注释或未显示单元格和脚注的摘录不能作证。比较原话时按完整码点合并中文排版空白，汉字数字参与可见文字核查，保留英文词间、数字分组和独立区块的边界，摘录仍须逐字命中。公式跳过字面命令之外未转义百分号后的注释，代码围栏只核对正文，忽略语言和元数据。保留有序的可见表格单元格。逐字匹配后再检查去掉边缘空白的可见范围。仅在同一轮内复用解析结果。只有实际入选的分块可作证，跨块代码须按原位置核实数字，缺上下文的 HTML、链接和公式片段不单独作证。命中选块后还要在原文同一位置核实可见文字和完整读数，避免丢失另一块定义的条件。原文其他位置不能补证，独立修订重试复用同一次恢复里的可见范围 |
| `runtime/verification-edits.ts` | 按原稿坐标校验唯一、不重叠的修订。整批失败后，至多 32 项的结构化建议可按顶层 Markdown 块、文内前提、相同检索问题与被同时修改的数值引语合组。在普通 Markdown 块引用和成对引号中提取完整数值断言，按可见文字及原稿位置核对逐字复述。学习辅助容器不整体视作引语。只关联同时提议改动的原话，不能按同一数字、单位、编号、来源或相似措辞合组。候选数值引语超过 32 个时保留整批原稿。核对同一块的局部改动和合稿，保留主语、指标、否定、比较、数量级、复合单位、区间端点和误差条件。相邻文字不跨可见块取词。无论选中表号还是整段，都按原对象逐处核对组别、顺序和完整读数。允许补入新组的同值读数，给原对象追加不同值仍须核对。组名与读数间可增删“的”、冒号、表号或轮次。只选名称时也要区别改名与读数互换。仅对本次一起修改的块检查读数转移。按数值关系前的完整名称区分组号、指标序号和测量值。连续的时间说明不作组名，分开核对不同时段的读数，人数还要核对动作。同段换名和跨段转移均核对完整对象与指标，区分乙组和新乙组、F1 和 F2、Recall@10 和 Recall@5。原话移走且给原主语分配了同指标的不同读数时，连同引语一起核查。对象名可在引语内或紧邻前文。按原文词界从名称末尾寻找完整指标，保留 `A: Accuracy` 和 `BERT: BERTScore` 里的重复字母。原句前后新增读数仍按完整对象区分。区分冒号前言、名称内部的括号和轮次说明。按可见原文中的空格识别英文句号后的名称，保留首字母缩写和型号内部的点。块引用分句沿用这些边界。段内同时有引语和重复读数时，按原稿与改稿中引号外的完整读数核对转移。引语含名称时按连接语或词界定位。跨段比对去掉名称后的原话时，按后缀起点重取其中的公式结构位置。用另一段的实际名称和同一指标核对，保留班号、模型名中的数字及标点。另一指标上的同名对象不能抵消原读数的变化。只在对齐指标时略过紧邻数值的近似词，原话中的限定仍逐字核对。单条原话需跨块追踪的主语超过 32 个时停止局部恢复。顿号、斜线和连接词可分隔两条完整读数。斜线两侧可以是不同的指标，各自在紧邻的分句核实数值关系，包括中英文计量和变化谓语。只在同一可见块和紧邻分句内判断，英文句号按原文间距分句。型号括注和规格斜线要核对原稿间距。保留 ViT-B/16、英文姓名缩写和置信水平后的指标。同一行连续的文献和短括注要逐项核对，遇到本读数的端点、范围或误差就不能只按主值联动。括注内另有完整读数时，后面的误差和端点只限定该项。同层复用正文的完整数值断言识别，包括差值、人数和比例描述的事件。分句前识别图表、章节、页码的范围和共用标记的并列编号。仅有出处时不另起读数。明确的出版信息分开核对年份与实际读数，保留紧接编号的实际人数和测量值。其他组和下一句的限定不并入。文献和括注后仍按紧邻读数时的规则核对运算、因子、上下标和复合单位。显式运算符后的量名可用中文等文字，也保留带币种、括号或引号的操作数。斜线后另起完整读数仍单独判断。单字母页码不截断 per 等完整单词。辨认两侧陈述时保留数字分组，略过成对短括注和文献，重新合并英文词间空白。计量原话自身也可有说明和页码，只在判断句型时略过。先核对概率动作、答题结果和分差，再处理人数。“答对 30% 的题目”给出结果，“答对 30% 的考生”只指对象。概率和百分比后的定语按动作位置判断。动作可以带有结果或位置说明，如“保留选中的单词不变”“用选中的词元替换原词”和“被选中的词元被保留在原来的位置”。“被保留在原位置的词元”和“用选中的词元替换的原词”只指对象。回答问题的主体仍按人员和作答动作核对。属性与结果须结合前面的动作和对象判断，例如“保留词元的原值”有独立动作，“被选中的词元的原值”只指属性。相对速度、时间变化及分项中省略“以”的概率说明也能构成陈述。区分“快约 60%”“10% 的概率保留原样”与“最快 10%”“10% 的概率采样器”等分位和名称。英文计量区分大写组名 A 与冠词。不能跨过分母另找指标或借下一个谓语拆开复合单位。保留组号内部的列表、km/h 等复合单位与算式因子。区分文献列表、式号、带文献编号或页码的型号标签与算式因子。型号可带连接号或空格，保留整数、点分版本号和显式版本括注。引语内外共用名称后的出处和年份边界。并列文献可用逗号、顿号、分号或范围连接号分隔，保留减法和下标。仅局部恢复保留中文名称到文献编号的原文空格，区分 `甲组 [1]` 与 `甲组[1]`。块引用分句不拆开文献页码。用词界和原文间距区分 Llama 3 F1、GPT-4 F1 和 2 x，分句开头的单个大写字母与带编号的百分比指标可用空格分开。中文或全角括号旁的空格折叠后，按完整型号和紧邻的年份或版本括注识别中文指标与 F1 等编号指标。按 Markdown 可见词界核对，链接地址不作括注。算式不截断分子、分母和相邻运算。含公式的可见文字相同时，局部恢复按需核对本地 KaTeX 的参数范围，结构不明则要求相同源码。详见[数值引语的评审记录与边界](../../../docs/specs/2026-12-29-ingest-continuity.md#评审记录)。按原稿与写入稿划分位置，逐组严格核验后按输入顺序重验合稿。位置不明、旧式无证据建议或结构变化不做局部恢复。将原话位置映射至整批修订后的正文，核对数字边界及相邻修订。各类修订均保留带数值、句读或冒号引出的引语，冲突说明放在引号外。在段落内分别按原稿与可见文字判断引导冒号和嵌套引号，结合后续引号配对区分换行、词内撇号、复数所有格和尺寸符号。带引号的称谓可按证据订正。核对 HTML、页头、脚注标记和链接标题，防止原文被移入隐藏内容。按本页材料和每条修订采用的网页摘录保护引文、整句、表格行和等式，图注按可见文字与原稿范围核对。来源行可无句末标点，孤立的同值数字不算原话。表格可按原行或整行有序的可见单元格匹配。按写入时的公式定界符核对新增或改动的公式，拒绝引入 TeX 百分号注释、未闭合的块公式或把原话移进公式。学习辅助修订限于同一 callout 内的显式引用行。引用行、公式闭合和 Mermaid 标签核对兼容 LF、CRLF 与 CR，标签修订保留原换行。按修订长度核对表格列数、单元格、图片、脚注、引用块与首个答案分隔符。整段被选中时也要核对原话仍在同一个区域，不能挤掉未选中的文字和图片。原稿与写入时的公式归一稿分别比对链接、图片、wikilink、代码和首个答案分隔符。核对归一后的题首到分隔符是否仍为同一部分，题干图与折叠答案图不能跨区。一条修订跨越题干与答案时，按首个分隔符的实际位置核对至少一侧逐字保留，允许在完整答案之前另起一行补充说明，同时重写两侧须分别定位。选区跨越题框起止时，修改题内须保留原来的题外文字。题框作为未改动的定位上下文时，允许就地更正选中的题外段落，不增加题外区块。允许改图注，联网核查还可在选中的 Mermaid 片段给含特殊字符的方框标签补双引号、清理行尾空白 |
| `runtime/verify-page.ts` | 按服务端 `AgentContext.isPromptSource` 在核查前排除主题简报分块，筛选、自检和网页应用使用一致的输入。区分用于避免重复外查的范围与实际采纳数。整批通过保留全部本地范围，局部恢复只排除改过的本地范围。两种路径均不把原样本地建议计入采纳。保留原句同时补网页依据仍计入采纳。部分采纳时，最终核查事件附带实际接受与未采用的建议数，按两阶段计，未采用稿不登记来源。按页固定搜索服务，按网址登记来源，保留同址采用的各段摘录和 `CitedSource.provider` 供续传。兼容旧筛选列表、旧自检修订和整篇回复，路径和新建或更新动作由服务端决定。搜索、应用证据与降级自检前复查停止信号。批次已停派时不将无效响应或同批首错降级为可复用的核查断点，在途成功的核查仍可保存。后续提案未采用时仍报告 `unverified` 及实际检索计数，仅在最终底稿已被本地修订改变时另带 `localRevised: true` |
| `runtime/supplement-page.ts` | Re-enrich 难点探针驱动正文缺口补全（校验 → 重写一次 → 回落原文） |
| `runtime/supplement-guard.ts` | Re-enrich 补讲保真护栏（转发 `wiki/rewrite-fidelity.ts`） |
| `runtime/commit-pending.ts` | 合并暂存页与元页并调用 Saga，采集在持锁登记前检查执行权及正文和元页基准，正常提交与恢复共用 `committedPageSlugs` 从变更提取页面，采集启用来源补偿记录并按完整的页面关联更新来源文件，没有新增关联时也要等回滚清理和索引恢复成功才可标为已回滚 |

### Skill 加载与注册（`skills/`）

| 文件 | 职责 |
|------|------|
| `skills/schema.ts` | `SkillFrontmatterSchema`（Zod `.strict()` 校验 skill YAML frontmatter） |
| `skills/builtin-manifest.ts` | 内置 skill 清单与可自动升级 / retired 历史 SHA-256 白名单 |
| `skills/loader.ts` | 从 vault 加载 Markdown skill 并在读取前跳过 retired ID |
| `skills/registry.ts` | `buildSkillRegistry` 播种、原版自动升级、retired 清理归档与内存注册表 |

### 工具治理与 29 个 Builtin（`tools/`）

| 文件 | 职责 |
|------|------|
| `tools/registry.ts` | `ToolRegistry` 容器（进程无关构造，无全局单例） |
| `tools/tool-context.ts` | `ToolContext` 能力接口定义（不暴露原始 `AgentContext`），传递生图的派发检查。采集的 `wiki.read` 只按规范 slug 读页。查询本任务 overlay 优先，磁盘回退、搜索和列表只读取已提交的页面 |
| `tools/profiles.ts` | 9 个 `ToolProfile`（`query:{read,propose}` / `fix:{links,contradiction}` / `curate:{auto,manual}` / `ingest:{planner,writer,enricher}`）与 `descriptionOverrides` |
| `tools/compile.ts` | `compileToolSet`（policy 强校验、page scope 包装、审计脱敏）与 `synthesizeFinishTool` |
| `tools/evidence-reader.ts` | Subject-scoped 页面关系/来源/健康、source chunk 检索与 keyset 分页读取 |
| `tools/evidence-results.ts` | Scope 外与不存在页共用的纯空 `WikiInspection` 契约 helper |
| `tools/builtin/index.ts` | `createBuiltinToolRegistry()` 聚合注册全部 29 个 builtin 工具 |
| `tools/builtin/checked-figure.ts` | 公共「生成 → 视觉核查 → 不合格重画 → WebP」能力与 job 级生图预算。新生成、核查、重试、重画前检查是否仍可派发。捕获生图和核查错误时再次检查，最后一次请求也透传停派原因 |
| `tools/builtin/image-generate.ts` | 独立图片端点和 Gemini 文本生图共用任务派发检查，包含 SDK 内部重试 |
| `tools/builtin/{wiki-read,wiki-search,wiki-list,wiki-inspect}.ts` | 当前 Subject 页面读取、检索、分页列出与元数据/关系/健康检查 |
| `tools/builtin/{source-search,source-read}.ts` | 当前 Subject 已解析来源 chunk 检索与有界文本窗口读取 |
| `tools/builtin/{subject-list,wiki-search-cross-subject,wiki-read-cross-subject}.ts` | Query 专用跨 Subject 列表与显式只读检索/读取 |
| `tools/builtin/{history-list,history-diff,history-revert}.ts` | Active Subject 操作时间线/diff 只读查询与回滚提案（`propose`） |
| `tools/builtin/{workflow-status,workflow-reenrich-start,workflow-research-start,workflow-cancel}.ts` | Active Subject 脱敏任务状态与工作流启停提案（`propose`） |
| `tools/builtin/{wiki-preview-change,wiki-move,wiki-image-insert}.ts` | Query 专用审批预览工具（`PreviewChangeToolInputSchema` 扁平 object、页面迁移与选区配图提案） |
| `tools/builtin/{wiki-create,wiki-update,wiki-patch,wiki-metadata-patch,wiki-link-ensure,wiki-delete,wiki-merge,wiki-split}.ts` | Fix / Curate 写动作工具（受 Profile、job capability、allowedSet 与 Guard 多重约束） |
| `tools/builtin/{web-search,image-generate}.ts` | Query 联网只读检索（结果留痕 `webResults`）与 Enricher 核查配图生成 |
