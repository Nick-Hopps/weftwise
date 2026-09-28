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
  - 从**最终正文**生成（现有 `summary` 来自 planner、先于正文写就且之后不更新，且偏长），一句话（中文约 50 字内），说明本页讲什么、依赖什么基础、为什么内容铺路；语言跟随 subject 的 languageDirective。
  - 存 frontmatter 新字段 `pathSummary`，**必须**同步加入 `WikiFrontmatter` 类型、`parseFrontmatter`、`serializeFrontmatter` 白名单——否则所有 parse → serialize 写入路径会静默丢弃。正文不渲染。
  - 刷新时机：ingest 新建/更新页时生成；re-enrich 时重生成；Fix / Curate / 手动编辑等局部改动不重算（已知代价：可能轻微过时）。
- **D5 两个共用 task**（`<pipeline>:<stage>` 开放命名空间，无需改 task schema）：
  - `reading-path:summary`——逐页生成 `pathSummary`（可路由便宜模型）；
  - `reading-path:order`——整体重排与局部插入。
- **D6 局部插入（> N）。**
  - 候选：复用 `search/hybrid-retrieval.ts::hybridRankSlugs`（FTS + 向量 RRF，未配 embedding 自动退纯 FTS），查询文本 = 新页「标题 + `pathSummary`」；
  - K 与 N 同口径由预算推算，上限 20；
  - 同批多个新页一次调用，候选取并集，LLM 同时决定新页间相对顺序；并集超预算则拆批；
  - 输出每个新页的 `after: <slug> | null`（null = 插到最前）；锚点不在候选集 → 确定性追加末尾并告警；
  - 召回为零时用清单末尾若干篇补足候选。实现时先确认 `pagesRepo.searchPages` 对长查询的匹配语义（AND/OR），据此决定截短或拆关键词。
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

- **清单存储**：`vault/.llm-wiki/reading-path/<subject-slug>.json`，内容 `{ version, order: [slug...], updatedAt }`。subject 改名不改 slug，路径稳定。
- **经 Saga 提交**：与 index.md 同一次 changeset / git commit。`wiki-transaction.ts` 的 auxiliary 路径白名单目前只允许资产与 `.llm-wiki/sources/<subject>/*.json`，需新增本文件路径。
- **清单校验（确定性修复）**：LLM 输出须为页面集合的一个排列——未知 / 重复 slug 丢弃；缺失页按旧清单中的相对位置补回；旧清单也没有的追加末尾。
- **排序生效点**：`/api/pages` 服务端按清单排序返回；侧边栏不再按标题排序；不在清单中的页按标题追加末尾。
- **生命周期**：Subject ZIP 导出 / 导入包含清单文件（`subject-archive-core.ts` 路径映射同步扩展，`slugOverride` 时落到新 slug 路径）；删除 subject 与 `/api/reset` 一并清理；`db:rebuild` 不受影响（文件即真实源）。
- **配置字段**：路由配置 schema 新增可选 `contextWindow`；`reading-path:order` 新增可选 `fullRerankLimit`。
- **并发**：`reading-path` job 属非 Ingest job，遵循 worker 既有「非 Ingest 独占」调度；写入受 vault 锁保护，读清单 → 提交之间按 `expectedPreHead` 防并发覆盖（参照改名同步 I1 的处置）。

## 成功标准

1. **顺序合理**：回填后「基础乐理」顺序符合研究提示词的教学脉络（音名半音 → 指板 → 音程 → 音阶调号 → 和弦 → 级数），「线性代数概览」排在前列。人工审阅，结论记入本文。
2. **重复稳定**：页面集合不变时连续整体重排 3 次，顺序完全相同或 Kendall τ ≥ 0.95。
3. **无序号**：index.md 与侧边栏不出现编号；frontmatter / slug 不含序号字段或前缀。
4. **N 计算**：`maxTokens` / `contextWindow` / `fullRerankLimit` 三者取最小，缺省值与边界情况有单测。
5. **清单校验**：未知 / 重复 / 缺失 slug 的确定性修复有单测；渲染结果完整性有单测。
6. **失败不阻断**：排序抛错时 ingest 完成、旧顺序保留、新页追加末尾、有 `ingest:warn`（单测）。
7. **frontmatter 往返**：`pathSummary` 经 parse → serialize 不丢失（单测）。
8. `npx tsc --noEmit -p tsconfig.json` / `npm run lint` / `npx vitest run` 全绿。

## 后续事项

- 手动「重新排序」入口与拖拽调整（D11）。
- `fullRerankLimit` 默认值按 eval 实测校准。
