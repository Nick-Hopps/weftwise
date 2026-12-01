# Plan：图位与核查过的位图

spec：`docs/specs/2026-12-01-figure-slots.md` · 分支 `feat/figure-slots`（worktree `.worktrees/feat-figure-slots`）

每个任务：先写失败测试 → 实现 → 该文件测试绿 → 一个提交。任务间可独立评审。

顺序按「并存加新 → 原子切换 → 删旧」排：T1–T5 只加新东西，生产行为不变（此时没有任何阶段会写图位，enricher 的工具也没换）；T6、T7 是两次切换；本次没有要删的旧机制（`generateImageAsset` 与旧包装语仍由卡片例图、选区配图使用）。

## T0 实测：包装语与核查提问（无生产代码）

**状态：已完成（2026-12-01）。** 第二轮达标：18 张真实位图，放行的错图 0 / 7，误拒的对图 0 / 11。定稿文字与数据见 spec「T0 实测」。

目的：补上 spec「风险与未验证项」的前两条，定下包装语和核查提问的最终文字。

- 三份逐项规格，题材不同：吉他指板八度形状（位置精确型）、井字棋局面（网格落位型，非吉他）、朝代时间轴（文字与顺序型，历史类）。
- 每份用图位包装语经 `ingest:image` 生成 4 张，共 12 张。
- 逐张人工对照规格标注每一条是否满足。
- 用通用核查提问（不含任何题材专属说明）经 `gpt-6.2-sol` 核查 12 张，输出逐条判定。
- 判据：**核查放行的图里人工标注为错的张数必须是 0**。同时记录误拒率（它决定重画成本）。
- 不达标就改提问方式重跑，至多 3 轮；3 轮仍不达标则停下，带着数据回去找 Nick（铁律 2）。
- 产出：包装语与核查提问的定稿文字、结构化输出的 schema，连同数据记入 spec「实测记录」。脚本放 scratchpad，不入库。

## T0b 实测：外观类位图（无生产代码）

**状态：已完成（2026-12-01）。** 图位加 `style` 键之前先做。14 张外观类真实位图 + T0 的 18 张示意图，用一套合并判据核查：放行的错图 0 / 12，误拒的对图 0 / 20。结论：`style` 只切换生图包装语，核查用同一套提问。定稿文字与数据见 spec「T0b 实测」。

## T1 图位纯函数

**状态：已完成（2026-12-01，`4be57b2b`，随后补了 `style` 键）。** 实现用 remark 解析取 offset，与 `bare-callout.ts` 同一手法。头部认四个键：`caption` / `why` / `style` / `aspect`。

- 文件：`src/server/wiki/figure-slot.ts`、`__tests__/figure-slot.test.ts`（与 `bare-callout.ts`、`quiz-separator.ts` 同处，都是正文结构的确定性处理）。
- `parseFigureSlots(markdown)`：找出顶层的 `figure` 围栏块，解析 `caption` / `why` / `aspect` 与 `---` 之后的条目；返回每个图位在正文里的起止位置。blockquote 内的、其他语言标记的围栏块不碰。
- `renderFigureImage(slot, url)`、`renderFigureFallback(slot)`：spec 里的两种 callout 形态。
- `replaceFigureSlots(markdown, results)`：按位置把图位换成对应形态，其余正文逐字节不变。
- `degradeAllFigureSlots(markdown)`：全部换成文字说明（供 T5 兜底）。
- 残缺图位（缺 `caption`、没有条目、规格超过 3000 字符）不抛错：能读出多少就以文字说明形态保留多少。
- 测试：正常解析、多个图位、残缺图位、非顶层不识别、替换后其余内容逐字节相等、两种形态都是合法 callout（复用 `findBareCalloutViolations` 断言零违规）。

## T2 核查调用

- 文件：`src/server/llm/provider-registry.ts`（结构化输出入口支持附带图片）、新文件 `src/server/llm/prompts/figure-check-prompt.ts`、对应测试。
- `generateStructuredOutput` 的 `options` 增加可选 `images`；有图时改用 `messages` 形态发送，无图时请求体逐字节不变（测试锁住）。
- `figure-check-prompt.ts`：T0b 定稿的合并判据 system 文字（两种图类型共用一份）、user builder、`FigureCheckSchema`（每条 `{ index, satisfied, note }` + `extras` + 总判定）。发送前把图片缩到长边 1024 的 JPEG。
- 路由 `ingest:image-check` 的显式配置判定：未在 `tasks` 里配置即视为不可用，不继承 `defaults`。先看 `ingest:image` 现有的显式路由预检是怎么做的，沿用同一手法。
- 测试：捕获式 fetch + 真实 openai provider model，断言请求体里带图片且 `store: false` 仍在；未配置路由时返回「不可用」而不是落到默认模型。

## T3 公共能力 `generateCheckedFigure`

- 文件：`src/server/services/checked-figure.ts`、`__tests__/checked-figure.test.ts`；`image-generate.ts` 小改。
- `generateImageAsset` 增加一个可选参数用于替换包装语，缺省行为不变（测试锁住卡片例图、选区配图走的提示词逐字节不变）。
- `buildFigurePrompt(style, caption, items, feedback?)`：按 `style` 选包装语——`diagram` 用 T0 定稿、`illustration` 用 T0b 定稿；重画时附上一张未满足的条目。
- `generateCheckedFigure({ caption, items, style, aspectRatio, subjectSlug, … })`：生成 → 核查 → 重画，最多共 3 张；核查调用出错重试 1 次，仍失败按未通过；核查路由不可用时直接返回失败。返回 `{ ok: true, output, asset }` 或 `{ ok: false, reason, problems }`，不抛错。
- **依赖**：`sharp` 加进 `package.json`（与主仓库 `node_modules` 里已有的 0.34.x 同一主版本线）。两处使用：核查前把图缩到长边 1024 的 JPEG；通过后把原始 PNG 转成 WebP（质量 90）再作为资产返回，资产路径扩展名 `.webp`。
- **单次任务的生图尝试上限 30**：计数器挂在任务上下文上，图位与 enricher 工具共用；每次调用生图前先扣减，扣不动就直接返回失败（原因注明「任务生图额度用完」）。
- 生图与核查通过参数注入，测试用假实现覆盖：一次通过、重画后通过、三次全败、核查报错、核查路由未配置、任务额度用完（含重画到一半用完）。断言失败路径不返回任何资产，通过路径返回的资产是 WebP。
- 用量记录与预算扣减：两类调用分别记在 `ingest:image` 与 `ingest:image-check`。

## T4 enrich 阶段的填图前置处理

- 文件：`src/server/agents/runtime/orchestrator.ts`、新文件 `src/server/agents/runtime/figure-slot-resolver.ts`、`checkpoint.ts`、对应测试；`ingest-service.ts::buildIngestSteps` 与 `reenrich-service.ts::reenrichSteps`。
- fanout 步骤新增声明式开关 `resolveFigureSlots`（与 `calloutGuards` 同一范式），ingest 和 re-enrich 的 enricher 步骤都打开。
- 开关打开时，每页在跑 enricher 之前：取到该页的上一阶段正文 → `parseFigureSlots` → 超过 10 个的直接退化 → 其余调用 `generateCheckedFigure`（同页并行上限 3；共用任务级的 30 次生图额度，额度用完的图位直接退化）→ `replaceFigureSlots` → 通过的图片资产按 `assetFor` 暂存进 `pending` → 把处理后的正文作为 enricher 的 `draftContent`。
- 新检查点种类 `figure-page`：填图完成即落盘，连同图片附件（沿用页级检查点已有的 `attachments` 机制）。续传时命中 `figure-page` 就跳过填图并恢复附件，避免重复生图。
- 任务事件 `ingest:figure`：生成、核查未通过（附条目）、通过、退化。事件数据带该图位的 `caption`、`style`、`why`。
- 测试（假的公共能力）：事件里能读到图位的 `why`；无图位时正文与事件都不变；有图位时 enricher 收到的是替换后的正文；失败的图位变成文字说明且没有资产进 `pending`；第 11 个图位不触发生成；续传命中检查点时公共能力调用次数为 0。
- 这一步合入后生产行为不变：还没有任何阶段会写图位。

## T5 落库前兜底

- 文件：`src/server/agents/runtime/commit-pending.ts`、对应测试。
- 提交前对每个页面条目跑 `degradeAllFigureSlots`；有改动就记一条 `ingest:warn`。覆盖 `off` 档（没有 enrich 阶段）以及任何漏网情况。
- 这是本文件里第一道会改内容的处理（现有两道终审只观测）。放在两道终审之前，让它产出的 callout 也被终审看到。
- 测试：带原始图位的条目提交后变成文字说明并有告警；不含图位的条目逐字节不变、无告警。

## T6 切换一：enricher 生图工具换契约

- 文件：`src/lib/contracts.ts`、`src/server/agents/tools/builtin/image-generate.ts`、`src/server/agents/tools/tool-context.ts`、`examples/skills/ingest-enricher.md`、`src/server/agents/skills/builtin-manifest.ts`、对应测试。
- 工具入参改为 `{ caption, items: string[], style?, aspectRatio? }`；`ImageGenerateInputSchema` 保留给卡片例图、选区配图。
- `tool-context.ts` 里绑定到当前页的 `generateImage` 改为调用 `generateCheckedFigure`。通过返回 `{ type: 'image', … }`，失败返回 `{ type: 'failed', problems }`。
- 额度：每页调用至多 10 次；通过后若页面位图总数（正文里已有的 + 本次任务已暂存的）会超过 10，则直接返回失败；任务级的 30 次生图额度与图位共用。
- `ingest-enricher` skill 升 v13：按 spec「调用方二」改写生图相关段落；改动前哈希登记进 `BUILTIN_UPGRADE_HASHES`。
- 工具契约与 skill 文字必须在同一个提交里切换，否则旧 skill 会按旧入参调新工具。
- 测试：新入参校验、失败结果不抛错、两条额度、skill 文本看门测试（不再出现 `concise visual request`，出现逐项规格的要求）。

## T7 切换二：writer 开始写图位

- 文件：`examples/skills/ingest-writer.md`（v10）、`examples/skills/ingest-writer-section.md`（v4）、`builtin-manifest.ts`、对应测试。
- 两个 skill 加入 spec「调用方一」的判据与写法：何时留图位、禁止用文字块模拟空间结构、表格与列表不受限、四个键各自的含义（含 `style` 何时用 `illustration`）、规格怎么写、只写理解所必需的事实、不为精确地理形状留图位、`off` 档不留图位。`ingest-writer-outline` 与 `ingest-planner` 不改。
- 确认图位能原样穿过 writer 之后的确定性处理：`assembleWriterPage`、逐节拼装、更新已有页的合并保真护栏。各加一条「正文带图位，产物里图位逐字节保留」的测试；哪一处会破坏图位就在这里修。
- skill 文本看门测试：两份 skill 都包含图位格式与「不得用代码块模拟」的禁令。
- 必须排在 T4、T5 之后：保证图位一出现就有人填、有人兜底。

## T8 配置与文档

- `llm-config.example.json` 增加 `ingest:image-check`；`config-example.test.ts` 若有相关校验则同步。
- `src/server/llm/CLAUDE.md`（task 表 + 变更记录）、`src/server/agents/CLAUDE.md`、`src/server/services/CLAUDE.md`、`CHANGELOG.md`。版本号不手动改：`.githooks/post-commit` 会按提交类型自动递增（`feat` 升 minor、`fix` 升 patch，其余不动）。

## T9 真实验收

克隆环境（vault 与数据库复制到 scratchpad，临时 worker 指向克隆；不写真实 vault），worktree 里的代码，本机真实配置外加 `ingest:image-check`：

1. 把 `guitar-fretboard-and-octaves` 关联的原始来源重新采集进克隆环境的一个新主题。
2. 取一份历史主题的现有来源，同样采集一次。
3. 在克隆环境里对一页存量页跑一次 re-enrich。
4. 按 spec「成功标准」四项逐项检查，所有图逐张人工对照规格。判断每张图是否必要时，对照任务事件里 writer 写的 `why`，并统计两页各留了多少图位。结果、未通过核查的图的情况、耗时与用量记入 spec「验证记录」。

第 3 项标准不达标则回到 T0 的提问方式迭代，不进入 T10。

## T10 收口

- `npx vitest run` / `tsc --noEmit` / `next lint`。
- 问 Nick 是否要独立评审；Critical / Important 修完再继续，Minor 记进 spec。
- 问 Nick 后 `--no-ff` 合入 main，在合并结果上重跑全量验证。
- 合并后：本机 `llm-config.json` 手工加 `ingest:image-check`，重启 `dev:all`。

## 已知要在实现中确认的点

- `ingest:image` 现有的「必须显式配置」预检具体写在哪、怎么判定（T2 沿用）。
- verify 阶段会按证据改写 callout。图位退化出来的文字说明也是 callout，可能被它改写；T9 里留意，若出现问题再决定是否让 verify 跳过 `[!diagram]`。
- 用户 vault 里的 skill 副本靠哈希登记升级；T6、T7 各自的哈希要用改动前的文件内容计算。
