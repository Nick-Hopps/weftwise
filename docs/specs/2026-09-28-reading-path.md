# 主题学习路线（Reading Path）

## 目的

生成的页面没有推荐阅读顺序。index.md 与侧边栏都按标题字典序排列：

- `wiki/meta-pages.ts::renderIndexPage` 按首个 tag 分组、组内 `title.localeCompare`；
- `components/layout/sidebar.tsx` 按 path 目录分组（现有 slug 全扁平 → 实际单组）、组内 `title.localeCompare`；
- `ingest-planner` 输出无任何先后信息。

现场实例：「基础乐理」的研究提示词给出了清晰的教学脉络（音名半音 → 指板八度 → 音程 → 大调音阶 → 和弦 → 级数进行 → 节奏 → 读谱），index 却以「三和弦与七和弦」开头；「线性代数概览」因首个 tag 是 `overview` 被单独成组排到最后。

## 目标不变量

> 每个 subject 有一条主题级学习路线；index.md 与侧边栏按它排列，且渲染结果永远完整（每个非 meta 页恰好出现一次）。路线是可整体重排的**软顺序**：界面不显示编号，页面 frontmatter / slug 不含任何序号字段或前缀。

## 决策（Nick 2026-09-28 盘问结论）

- **D1 数据模型：单一主题级有序清单。** 规模只决定「新页如何插入清单」，不切换数据模型——避免「≤N 用整体顺序、>N 用局部依赖」两套数据在阈值处断层（跨阈值需回填全部关系、删页回落又要切回）。
- **D2 两种插入策略，写同一份清单。**
  - 页数 ≤ N：**整体重排**。LLM 看全部页的排序摘要 + 当前顺序，输出整份新顺序；指令要求「把新页插进去，旧页仅在确有必要时移动」，抑制模型抖动。
  - 页数 > N：**局部插入**。见 D6。
- **D3 N 由系统计算**，取三者最小：
  - 输出预算可容纳篇数：由 `reading-path:order` 路由的 `maxTokens`（映射 `maxOutputTokens`）推算；
  - 输入预算可容纳篇数：由路由新增可选字段 `contextWindow` 推算（未填按 32k），扣除固定指令与输出预留；
  - 质量上限：`fullRerankLimit`，默认 80，可在 task 配置覆盖——「装得下」不等于「排得好」（lost in the middle），初值为先验，待成功标准 1/2 实测后调整。
  - 不做上下文窗口自动探测：`LanguageModelV2` 只暴露 `provider`/`modelId`/`supportedUrls`，`@ai-sdk/*` 与 gateway 类型均无窗口字段；供应商原生接口只有 Gemini / Ollama 可查，主路径的 OpenAI-compatible 三方代理不可靠；「超长报错再缩」受代理错误体不透明所限不可行。也不维护内置「模型 → 窗口」表（代理别名对不上、随模型更新过期）。
- **D4 排序摘要 `pathSummary`。**
  - 从**最终正文**生成（现有 `summary` 来自 planner、先于正文写就且之后不更新，且偏长），一句话（中文约 50 字内），说明本页讲什么、依赖什么基础、为什么内容铺路；语言跟随全局 wiki 语言（`getWikiLanguage()` → `renderLanguageDirective`，项目无 per-subject 语言）。
  - 生成位置（2026-09-28 落点核查后修订，原定「verifier 之后加逐页 pipeline step」不可行：augmentation `off` 时 `buildIngestSteps` 去掉 enricher/verify；fanout 输出必须是整页 `ChangesetEntry`，小结构接不进 frontmatter）：在 `finalizeIngest` 内对 `ctx.pending` 中本批页的最终正文逐页直接调用 `generateStructuredOutput('reading-path:summary', …)`，改写 entry frontmatter 后再 `commitPending`（读最终内容的先例：`pendingPageTags`）。已知代价：直接调用不经 `ctx.budget` 记账（与 `research:brief` 等一致），每页输出仅一句话。
  - 存 frontmatter 新字段 `pathSummary`，**必须**同步加入 `WikiFrontmatter` 类型、`parseFrontmatter`、`serializeFrontmatter` 白名单——否则所有 parse → serialize 写入路径会静默丢弃。正文不渲染。
  - 刷新时机：ingest 新建/更新页时生成；re-enrich 时重生成；Fix / Curate / 手动编辑等局部改动不重算（已知代价：可能轻微过时）。
- **D5 两个共用 task**（`<pipeline>:<stage>` 开放命名空间，无需改 task schema；仅作 `generateStructuredOutput` 的 task 名，**不做成 skill**——`skillTaskKey` 只替换首个连字符，skill id `reading-path-summary` 会路由成 `reading:path-summary`）：
  - `reading-path:summary`——逐页生成 `pathSummary`（可路由便宜模型）；
  - `reading-path:order`——整体重排与局部插入。
- **D6 局部插入（> N）：标题级全景为主，检索候选为末级兜底。**（2026-09-28 修订：原定以 `hybridRankSlugs` 检索 K 个候选为主。核查发现当前环境未配 `tasks.embedding`、`page_embeddings` 为空，只剩纯 FTS；FTS 表用默认 `unicode61` 分词，连续中文成单一 token，`sanitizeFtsQuery` 为引号词隐式 AND——中文主题下「标题 + pathSummary」查询基本零召回，局部插入会恒退兜底。）
  - **标题级全景**：LLM 看**全部**页的 slug + 标题（按当前顺序、不带摘要）+ 新页 `pathSummary`，输出每个新页的 `after: <slug> | null`（null = 插到最前）；同批多个新页一次调用，LLM 同时决定新页间相对顺序。不依赖 embedding / FTS，且看得到路线全局。
  - 标题全景容量 `N_title` 与 D3 同一预算公式（每篇仅 slug + 标题）推算，不设质量上限（只选锚点）。
  - **末级兜底**（页数 > `N_title`）：复用 `hybridRankSlugs`（配了 embedding 走向量，否则 FTS），查询文本 = 新页标题 + `pathSummary`，K 与预算同口径、上限 20；召回不足时用清单末尾若干篇补足，并告警。
  - 锚点不在给定集合 → 确定性追加末尾并告警。
- **D7 触发路径：一个核心函数，两种接法。**
  - **Ingest（含 Research 批量话题）**：`finalizeIngest` 内联——为本批页生成摘要 → 重排 → 以新顺序渲染 index.md，同一 Saga 一次提交（不另起 job，避免先提交「新页堆末尾」的 index 再提交重排版的双提交与错序窗口）。
  - **其他新建路径**（Save-to-Wiki / Query 建页提案 `createPageInSubject`、Curate `createPage`、History 回滚恢复）：入队新 job 类型 `reading-path`；同 subject 已有排队中的同类 job 则不重复入队。job 补齐缺失 `pathSummary` → 重排 → 写清单 → 重渲染 index.md。顺带补上「非 ingest 建页后 index.md 不更新」的既有缺口。
  - **删除**：不调 LLM。清单中失效 slug 在渲染时确定性剔除；index.md 随下次重排刷新。
- **D8 失败语义。** Ingest 内联排序失败不阻断 ingest：保留旧顺序、新页追加末尾、emit `ingest:warn`。`reading-path` job 失败按普通失败 job 可见、可重试。
- **D9 分组。**
  - index.md 去掉按 tag 分组，改为按路线顺序的扁平列表，条目格式不变（`[[slug|标题]] — summary`），不加编号；tag 浏览由既有 `/tags` 页承担。
  - 侧边栏保留 path 目录分组机制，组内按路线顺序，组间按「组内首篇在路线中的位置」排序。
  - index intro 文案由「主题下所有页面的分组索引」改为「按推荐学习顺序排列」一类表述；`meta-pages.ts::INTRO_PATTERNS`（改名同步依赖）须同时识别新旧两版文案。
- **D10 存量回填**：一次性脚本 `npm run vault:backfill-reading-path`，为每个 subject 入队 `reading-path` job。缺 `pathSummary` 的页在排序输入中确定性兜底为「标题 + 截断的 `summary`」；ingest 内联路径**不**为老页补摘要（单次 ingest 成本只随本批页数增长），补摘要由 `reading-path` job 负责。
- **D11 本期不做手动干预入口**（「重新排序」按钮、拖拽调整），记为后续事项。拖拽与自动重排语义冲突，需「用户约束优先」的锁定语义另行设计；临时手段是直接编辑清单文件（git 受控，最小改动策略下通常保留，但不保证）。

## 约束

- **清单存储**：`vault/.llm-wiki/reading-path/<subject-slug>/order.json`，内容 `{ version, order: [slug...], updatedAt }`。subject 改名不改 slug，路径稳定。采用「每 subject 一目录」形态，使删除 / reset / ZIP（条目须 ≥2 段、按目录映射）沿用既有逻辑。
- **经 Saga 提交**：与 index.md 同一次 changeset / git commit，作为 auxiliary entry（新 `auxiliaryKind: 'reading-path'`）。`wiki-transaction.ts` 的 auxiliary 路径白名单目前只允许资产与 `.llm-wiki/sources/<subject>/*.json`，需新增本文件路径。
- **清单校验（确定性修复）**：LLM 输出须为页面集合的一个排列——未知 / 重复 slug 丢弃；缺失页按旧清单中的相对位置补回；旧清单也没有的追加末尾。
- **排序生效点**：`/api/pages` 服务端按清单排序返回；侧边栏不再按标题排序；不在清单中的页按标题追加末尾。
- **生命周期**：Subject ZIP 导出 / 导入包含清单文件（`subject-archive-core.ts` 路径映射同步扩展，`slugOverride` 时落到新 slug 路径）；删除 subject 与 `/api/reset` 一并清理；`db:rebuild` 不受影响（文件即真实源）。
- **排序生效点的波及**：`/api/pages` 的其他消费方（header、编辑器页面列表、tag 视图）随之变为路线顺序，属预期。
- **配置字段**：`LLMRouteConfigSchema` 新增可选 `contextWindow` 与 `fullRerankLimit`（后者仅 `reading-path:order` 消费）。schema 非 `.strict()`，未声明的键会被 zod 静默剥离，故须三处同步：zod schema、`task-router.ts::resolveTask` 的显式拷贝、手维护的 `llm-config.schema.json`（`additionalProperties: false`）；`llm-config.example.json` 若列出新 task，同步 `config-example.test.ts` 的 key 清单。
- **job 去重**：`reading-path` 入队用 `queue.getOrCreateJobAtomic`，matcher 只认同 subject 的 `pending` job（`lintRanAt: null` 时候选含已完成 job，须在 matcher 过滤）。
- **并发**：`reading-path` job 属非 Ingest job，遵循 worker 既有「非 Ingest 独占」调度；写入受 vault 锁保护，读清单 → 提交之间按 `expectedPreHead` 防并发覆盖（参照改名同步 I1 的处置）。

## 成功标准

1. **顺序合理**：回填后「基础乐理」顺序符合研究提示词的教学脉络（音名半音 → 指板 → 音程 → 音阶调号 → 和弦 → 级数），「线性代数概览」排在前列。人工审阅，结论记入本文。
2. **重复稳定**：页面集合不变时连续整体重排 3 次，顺序完全相同或 Kendall τ ≥ 0.95。
3. **无序号**：index.md 与侧边栏不出现编号；frontmatter / slug 不含序号字段或前缀。
4. **N 计算**：`maxTokens` / `contextWindow` / `fullRerankLimit` 三者取最小；`N_title` 同口径（无质量上限）；缺省值与边界情况有单测。
5. **清单校验**：未知 / 重复 / 缺失 slug 的确定性修复有单测；渲染结果完整性有单测。
6. **失败不阻断**：排序抛错时 ingest 完成、旧顺序保留、新页追加末尾、有 `ingest:warn`（单测）。
7. **frontmatter 往返**：`pathSummary` 经 parse → serialize 不丢失（单测）。
8. `npx tsc --noEmit -p tsconfig.json` / `npm run lint` / `npx vitest run` 全绿。

## 实现偏差

- **D7 触发路径补充**：Curate 的 `splitPage` 同样会新建页，与 `createPage` 一并入队；审批路径按 `planCreatesPages`（affectedPages 含 create）判定，覆盖 create、move 出的新 slug 与回滚恢复已删页。入队均为 best-effort（`tryEnqueueReadingPath` 失败只记日志），漏排由下一次重排把不在清单的页当新页补上。
- **reading-path job 不刷新 `updated`**：补 `pathSummary` 只是排序元数据，页面内容未变。
- **删除 / reset / ZIP 导入的清单目录只在存在时才进提交路径**：实测暂存从未存在过的路径会整体失败（fatal），而这几处的提交失败被吞掉。既有的 `raw/`、`.llm-wiki/sources/`、`assets/` 路径有同样隐患，未在本次处理。
- **示例配置不写 `contextWindow`**：示例默认模型的窗口没有可靠来源，不虚构；两个 task 的 `maxTokens` 按示例默认的推理模型给足（摘要 4096、排序 16384）。
- **已知限制**：推理模型的思考 token 计入 `maxOutputTokens`，输出侧容量推算（按 slug 数）会偏乐观；`reading-path:summary` / `order` 的直接调用不计入 ingest 的 `ctx.budget`。

## 评审处置（独立子代理，范围 `243ef028..3103440f`）

- **I1 采纳（Important）**：同 subject 的 ingest 可并发（`decideClaim` 只按类型限流），后提交者用启动时的页面集合写清单与 index，会漏掉并发 ingest 刚提交的页。修法：`finalizeIngest` 提交后比对 DB 页面集合与本次清单，有漏页即 `tryEnqueueReadingPath`，由 job 补排并重渲染完整 index（D8 不阻断 ingest 的前提下恢复完整性）。先写测试（提交后出现并发页 → 入队；一致时不入队）。
- **I2 采纳（Important）**：`maxTokens` 挤占整个窗口时容量为零，旧实现仍以空锚点调 LLM、新页全落到最前且无告警。修法：预算为零直接走确定性追加（mode `fallback`）并告警提示检查 `contextWindow` / `maxTokens`，零 LLM 调用。
- **I3 采纳（Important）**：锚点插入只按旧页标题开销判容量，新页条目开销与输出开销未计入；全新大主题（回填）会把全部摘要塞进一次调用。修法：`computeCapacity` 输出 `inputBudget` / `placementCap`；插入按「锚点开销 + 新页开销 ≤ 输入预算、条数 ≤ placementCap」分批；全部是新页且超过 n 时先对前 n 篇整体重排播种，其余分批插入。测试断言每批 prompt 不超出输入预算。
- **M1 采纳**：本批更新页摘要生成失败时，沿用 pending 内容里保留的旧 `pathSummary` 参与排序。
- **M2 采纳**：规整模型回显的 `slug [NEW]` 与空白；整体重排发生修复时给出告警。
- **M4 采纳（前半）**：入队去重的候选查询传当前时间，SQL 层即排除已完成 job。
- **M5 采纳**：只有一篇页面时不调 LLM。
- **M3 记录**：页面 move 后新 slug 不在清单里，由 job 重新定位（多一次 LLM 调用、位置可能变）；可在 move 时确定性地原位替换 slug，另议。
- **M4 记录（后半）**：审批 finalizer 抛「稍后重试」的 409 时本次不入队，由下一次重排自愈。

## 验证记录（2026-09-28，分支 feat/reading-path）

- 各任务先红后绿；评审修正后 `npx tsc --noEmit -p tsconfig.json` exit 0、`npm run lint` exit 0（唯一 warning 为既有 `indexer.ts` 未用导入）、`npx vitest run src/server` 246 文件 / 2649 用例通过（修正前全量 395 文件 / 3764 用例通过）。
- **真实数据走查在副本上进行**：`data/wiki.db`（sqlite `.backup`）与 `data/vault` 复制到会话 scratchpad，脚本断言 `VAULT_PATH` / `DATABASE_PATH` 指向副本才运行；直接调用 `runReadingPathJob`，不启动 worker（副本 DB 里的其他 job 不会被执行）；真实 vault 零改动。模型：taluna 配置下的 `deepseek:deepseek-flash`（推理模型）。
- **成功标准 1（人工审阅，通过）**：
  - 基础乐理：音名半音 → 节奏 → 指板八度 → 音程 → 读谱 → 大调音阶调号 → 三和弦七和弦 → 和弦级数 → 换调变调夹。音高主链与研究提示词的脉络一致，节奏 / 读谱两条独立分支前置。
  - 线性代数：概览 → 向量空间 → 矩阵 → 线性方程组 → 线性变换 → 行列式 → 行列式几何 → 秩 → 克莱姆法则 → 特征值。「概览」居首。
  - 世界史 / 社会学导论顺序合理；游戏开发仅 1 篇，零 LLM 调用。
- **成功标准 2**：页面集合不变时不调 LLM（mode `none`），顺序恒等——按字面满足。更严格的实测：
  - 「只加一篇新页」3 次 × 2 主题：老页相对顺序 6/6 不变（τ=1.000），新页落点与原位置相同或差一格。
  - 从零整体重排 3 次：两两 τ 乐理 0.778 / 0.889 / 0.889、线代 0.778 / 0.911 / 0.867，**低于 0.95**；波动集中在独立分支（节奏、读谱、秩），主链稳定。影响面是存量回填那一次的结果，之后的增量更新稳定。
- **走查发现并已修**：模型会把正文 `[[slug]]` 抄进摘要 → prompt 禁令 + 确定性剥离（`f2692564`）。
- **走查发现的配置问题（未改代码）**：
  - 未给 `reading-path:order` 配路由时继承 defaults 的 `maxTokens: 8192`，deepseek-flash 线代一次排序思考即耗尽 8192（`reasoningTokens: 8192`，可见输出为空）→ job 可见失败、零写入（符合 D8）。实测该次成功排序输出 9985 token。
  - 把 `maxTokens` 提到 32768 而不配 `contextWindow` 时，默认 32k 窗口扣掉输出预留后预算为零 → 按 I2 修正走确定性兜底并告警（全新主题会按标题排）。评估时为继续测质量，在 worktree 的配置副本里设了 `contextWindow: 131072`（评估假设，非模型事实）。

- **推理档位对比（Nick 追问「能否区分 thinking 与 content」后补测，同一副本、deepseek-flash）**：计数上可区分（usage 单列 `reasoningTokens`），预算上不可——`maxTokens` 是思考 + 正文合计上限；单独限制思考靠各 provider 参数（Anthropic `thinking.budgetTokens`、Google `thinkingBudget` 为精确预算；OpenAI `reasoningEffort`、DeepSeek `thinking.type` / `reasoningEffort` 只有档位）。

  | `reading-path:order` 配置 | 单次耗时 | 输出 token | 从零重排 τ（乐理 / 线代） | +1 新页老序不变 | 乐理新页落点（原 4） |
  |---|---|---|---|---|---|
  | 默认思考 | 46–55s | ≈5–10k | 0.78–0.89 / 0.78–0.91 | 6/6 | 4、3、3 |
  | `thinking.type: disabled` | 0.7–1s | 59–87 | 0.67–0.89 / 0.91–1.00 | 5/6 | 3、0、8 |
  | `reasoningEffort: low` | 5–43s | 1.0–9.7k | 1.00 ×3 / 0.87–1.00 | 6/6 | 4、3、3 |

  结论：思考对独立分支的定位有用但不需要多，推荐 `reasoningEffort: low` + `maxTokens: 16384`（low 档输出峰值 9745，8192 不够）。16384 在默认 32k 窗口下仍留约 15k 输入预算，整体重排容量由质量上限 80 决定——**D3 的 32k 默认值维持不变**（此前「改 128k」的提议撤回：零预算兜底只在评估时把 `maxTokens` 提到 32768 才出现）。示例配置与 `config-example.test.ts` 已按此锁定；思考耗尽预算时排序调用改抛可操作报错（`explainReasoningExhaustion`）。

## 后续事项

- 手动「重新排序」入口与拖拽调整（D11）。
- `fullRerankLimit` 默认值按 eval 实测校准。
- move 时清单内原位替换 slug（M3）。
- 删除 / reset / ZIP 导入的既有提交路径隐患（见「实现偏差」）。
