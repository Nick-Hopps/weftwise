# 难点锚定的可理解性重构（去个性化 + 深入解释卡片 + 长文 writer）

- 日期：2026-09-01
- 状态：待评审
- 来源：Nick 对 wiki 页面「结构完整但深入解释与可理解性不足」的长期使用反馈 + 一轮盘问敲定的决策集

## 一、目的

LLM 在本系统中的两个根本目的：

1. **整理并总结获取的材料，生成高质量、给人看的文本**；
2. **通过案例分析 / 图像生成增强复杂概念的可解释性，提升阅读理解效率**。

当前实现的验收面只覆盖正确性（verifier）与结构健康（lint/Health），**可理解性没有任何锚点、分配机制和度量**，导致产出稳定收敛在「结构完整、处处均匀浅」。本轮重构把「深度」从全局旋钮（subject 级 `augmentationLevel`）改为**难点锚定的分配问题**，并为可理解性建立验收基线。

## 二、根因诊断（现状为什么产出浅页）

1. **覆盖式 checklist prompt 产出均匀薄涂**：`renderExpositionDirective` 把 8 种成分挤进一次调用，模型每样来一点、哪样都不深；全链路没有环节回答「这个主题真正难在哪」。
2. **深度是全局旋钮不是逐概念分配**：同一档位套所有页面，简单概念过度铺陈、难概念篇幅不足。
3. **质检不对称**：事实有 verifier、结构有 lint，讲得懂不懂没有 gate——没被验收的属性不会稳定出现。
4. **案例分析无一等公民地位**：worked example 是 exposition 清单一行；enricher 禁 example callout，writer 没写好无补救层。
5. **个性化层（reshape/认知透镜）是无锚点成本**：系统实际单租户（`LOCAL_USER_ID` 单读者），canonical 中性 / 读时个性化的分层为不存在的第二读者付架构税；reshape 无 source chunks、不经 verifier，4 维 stylePrefs + 背景描述撑不起「重塑」，且只改表述、不解决解释缺失。
6. **writer 的 JSON 封套税**：几千字 markdown 塞在 `generateObject` 的 JSON string 字段里单发产出，文风与篇幅都受隐性压制。

## 三、决策记录（盘问结论，均已获 Nick 确认）

| # | 决策 | 结论 |
|---|------|------|
| D1 | quiz/mastery 闭环去留 | **保留**。掌握度与「个性化讲法」正交（记录的是客观答题事实），且 `quiz-wrong` / `selection-ask` 正是难点表的现成后验信号源。只退役 style 学习链（`self-report-hard/easy` → `stylePrefs`）与 reshape 专属证据入口（`reshape-request`、`concept-unknown`） |
| D2 | 深入解释卡片归宿 | **独立持久 + 可一键并入正文**。卡片是「即时深挖的暂存区」：锚到段落、可查看可编辑；读者确认有价值可走现有 PendingAction 审批流并入 canonical 正文。解释最终沉淀进唯一真源，未并入的卡片保持轻量附注地位 |
| D3 | 难点表形态 | **概念粒度 + 读时派生**。行 = 一个概念（对齐 wikilink slug 或术语），subject 作用域；DB 表存先验快照（planner 生成：公认难度 + 所需解释形态：推导/案例/图）；后验不写回表，仿 mastery 模式从 `page_evidence` 读时派生叠加——先验是快照，后验永远可回溯原始证据，不做两套账 |
| D4 | writer 长文路线 | **自适应两档**。丢弃 generateObject 单发，改 `generateText` + 服务端确定性组装 frontmatter；普通页整页单发，难点表判定需深挖的页升级为「大纲 → 逐节 fanout → 确定性拼装」（天然配 checkpoint 续传）。**一期先落地单发档，逐节档后置** |
| D5 | 卡片生成机制 | **文本同步流式，例图异步追加**。点击后立即流式生成文字（输入：选区 + 所在段落 + 难点表条目 + 页面上下文，仿 Ask AI）；模型判定需要例图时卡片内占位，后台走 `ingest:image` job 补图（复用 image-insert 的锚点/Saga 机制） |
| D6 | verifier 核查预算 | **随档位缩放**。普通页维持每页搜索上限 3；深挖档页面提至 6–8，或改按节 fanout 核查（每节单独 triage，对齐 checkpoint） |
| D7 | 存量处理 | **删 reshape 全家，浅页渐进升级**。renditions 表/assets/UI 入口随功能删除（删除类操作执行前单独向 Nick 确认）；存量浅页不批量重刷，靠深入解释卡片（可并入）与手动 re-enrich 按真实阅读需求渐进升级 |
| D8 | 可理解性验收 | **建 rubric 评分基线**。eval 脚本 + 固定页面样本集，强模型按 rubric（难点是否展开解释 / 案例是否走通 / 跳步密度 / 术语未定义先用）逐页打分；新旧链路同源文档对比出数字。纪律对齐 `eval:retrieval`：改 writer/enricher prompt 必附前后分 |

## 四、范围

### 移除（reshape / 个性化退役）

- `services/reshape-service.ts`、`llm/prompts/reshape-prompt.ts`、`reshape:page` task 路由与 `isReshapeConfigured()`
- `db/repos/renditions-repo.ts`、renditions 相关 schema、`/api/lens/*`、`/api/rendition-assets/*`
- `lib/page-view-preference.ts`、`page-actions` / `wiki-reading-view` 中的 reshape 入口与视图切换
- concept-map 的 reshape 消费面（`selectNeighborhood` 等纯函数若无其他消费者则一并退役；快照持久化机制随 rendition 走）
- style 学习链：`STYLE_BEARING_EVIDENCE_KINDS`、`stylePrefs` 的学习与消费（reenrich `profileHint` 改为难点表驱动）
- EvidenceKind 中 `reshape-request`、`concept-unknown`、`self-report-hard/easy` 的**写入入口**（历史行保留，枚举是否收缩见开放问题 O4）
- AGENTS.md「Cognitive Lens / 已知概念地图 / 逐页掌握度」相关段落同步修订（掌握度保留，只删 reshape 消费面）

### 保留不动

- quiz/mastery 全链路：enricher `[!quiz]` → 判分交互 → `page_evidence` → `deriveMastery` → 复习到期/Dashboard
- `selection-ask` 证据流（成为难点表后验信号）
- verifier 三段式联网核查骨架（只调预算与按节核查）
- Saga / subject / 工具治理等全部既有约束

### 新增 / 重做

1. **概念难点表**（新 DB 表 + repo + 派生纯函数）：planner 阶段生成先验行；读接口 = 先验 ⊕ `page_evidence` 后验叠加（深入解释点击、`selection-ask`、`quiz-wrong`）。
2. **writer v7**：`generateText` + 服务端组装 frontmatter；输入增加难点表条目；篇幅按条目难度分配；exposition 从 checklist 改为「难点定向展开」指令。
3. **enricher 重做（保留骨架）**：四类 callout + `image.generate` 不变；「哪里加、加什么」的决策输入换成难点表条目（配图/quiz 落在标注难点上），`augmentationDirective` 密度档保留。
4. **深入解释卡片**：选中菜单新入口 → 同步流式生成 → 独立持久实体（段落锚点，复用 `PersistedMarkdownBlockAnchor` + image-insert 的锚点重定位）→ 可编辑 → 一键并入正文（PendingAction）→ 点击事件写入证据流（新 EvidenceKind，如 `deep-explain-request`，负向）。
5. **re-enrich 改造**：`profileHint` 退役，gap 探测输入换难点表；fidelity guard 机制保留。
6. **verifier 缩放**：档位感知的搜索预算。
7. **`eval:comprehensibility`**：rubric 评分脚本 + 固定样本集 + npm script，进「检索改动纪律」同款条款。

## 五、约束

- C1 canonical 页面是唯一真源；卡片并入后原卡片归档或删除，同一解释不得双存放地长期并行。
- C2 卡片锚点必须处理页面重写后的漂移（复用 image-insert 的原文/prefix/suffix 重定位；定位失败卡片降级为「未锚定」而非静默丢失）。
- C3 难点表概念行必须与 wikilink/页面身份对齐可解析（跨页共享难度），自由术语行允许但需归一化规则（见 O2）。
- C4 quiz 证据的 anchor（问题文本 hash）不因 writer/enricher 重做断裂——enricher 重写页面时既有 quiz 尽量保留原文。
- C5 `generateText` 产出必须经服务端 markdown 解析/frontmatter 组装校验后才进 changeset；「模型不负责文件格式」写入 AGENTS.md 替换原「禁止直出 markdown」条款。
- C6 深挖档 token 成本受 `agentMaxTokensPerJob` 预算预检约束；逐节 fanout 的成本模型需更新 `ingest-prep` 估算。
- C7 所有删除类操作（表 drop、目录清理）执行前单独确认。

## 六、成功标准

- S1 `eval:comprehensibility` 基线建立，新链路同源文档对比旧链路 rubric 分显著提升（目标：样本集平均分提升，且「难点是否被展开解释」维度提升最大）。
- S2 深入解释 e2e：选中 → 流式卡片 → 例图异步落地 → 编辑 → 并入正文（PendingAction 批准）→ 证据流出现对应条目 → 难点表派生读接口反映该信号。
- S3 reshape 全家移除后 `npm run lint` + vitest 全绿，无死引用；quiz/mastery 回归用例不受影响。
- S4 新 ingest 一条龙验收：planner 产难点表 → writer 按难点分配篇幅 → enricher 按难点落 callout/图 → verifier 按档位核查 → 提交后难点表可查询。
- S5 每项 prompt 改动附 rubric 前后分（纪律条款进 AGENTS.md）。

## 七、开放问题（Minor，plan 阶段决）

- O1 深入解释与既有 selection-ask 悬浮追问的入口关系：并存两按钮还是合并为一个菜单（倾向：同一选中菜单两项，语义不同——追问是对话、深入解释是持久卡片）。
- O2 难点表概念对齐规则：优先绑定既有页面 slug/alias，无对应页的术语用归一化字符串键；同术语跨 subject 不共享（subject 作用域）。
- O3 卡片存放位置：DB 表（倾向，动态实体、每次编辑不过 Saga）vs vault sidecar；若 DB 需明确它不属于「可从 vault 重建的缓存」，backup/rebuild 口径要同步说明。
- O4 退役 EvidenceKind 的枚举处理：保留枚举值只封写入口（倾向，历史行免迁移）vs 收缩枚举 + 迁移。
- O5 逐节 fanout 档（D4 二期）的节间连贯性机制：running example 贯穿、术语表注入，落地时单独小盘问。
- O6 难点表是否给 UI（查看/手动修正难度）：一期不做，先验+后验自动运转，观察后再定。

## 八、分期建议（plan 阶段细化）

1. **P1 难点表 + writer v7（单发档）+ enricher 重做 + verifier 缩放**——新 ingest 链路整体升级，含 eval 基线先行（先给旧链路打分留底）。
2. **P2 深入解释卡片**（同步流式 + 异步图 + 并入正文 + 证据流接入）。
3. **P3 reshape/个性化退役**（依赖 P2 提供替代的「按需深挖」能力后再删，符合「并存加新 → 原子切换 → 删旧」）。
4. **P4（后置）writer 逐节 fanout 档**。
