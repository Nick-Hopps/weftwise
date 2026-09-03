# P2 Plan：深入解释卡片（选区 → 流式卡片 → 异步例图 → 可并入正文）

- 日期：2026-09-01
- 对应 spec：`docs/specs/2026-09-01-difficulty-anchored-comprehensibility.md`（P2 期；决策 D2/D5、开放问题 O1/O3）
- 分支：`feat/explain-cards`（worktree 隔离）
- 纪律：每任务测试先行；最小可独立测试、可独立评审

## 已定决策

- **O3 卡片存放（Nick 2026-09-01 拍板）**：DB 表。`explain_cards` + `explain_card_assets`（例图 base64，仿 rendition-assets 模式）。编辑不过 Saga、即改即存；**并入正文后内容才进 vault 真源**——与「暂存区」定位（D2）自洽。代价明示：未并入卡片不受 git 版本控制、不进 subject 归档、`db:rebuild` 不可重建（归档导出适配留作后续增强，本期不做）。
- **D5 生成机制**：文本同步流式（仿 /api/query 的内联 SSE 协议），例图异步 job。
- **D-4 兑现**：本期把难点表**后验派生首次接线**——卡片生成的 prompt 输入取「先验 ⊕ `deriveConceptDifficulty` 派生」（`difficultyRepo.listByPageSlugs` + evidence），P1 预留接口开始有真实消费者。
- **O1 入口（plan 内定，推荐）**：与 Ask AI 追问共用同一选区悬浮控件，扩展为两个动作（追问 / 深入解释）；语义区分——追问是对话，深入解释是持久卡片。
- **小决策（推荐值）**：`deep-explain-request` 证据为 negative/strong（与 `selection-ask` 同权）；并入正文批准后卡片标记 `merged` 并默认收起（不删除，保留追溯）；卡片收起态存 DB（单用户，无多端冲突）。

## 复用接缝（摸排结论）

- 选区：`hooks/use-text-selection`（`SelectionInfo{text,section,blockStart,blockEnd}`）+ `selection-text.ts` 纯函数 + `SelectionAnchorInput` 契约。
- 锚点：`wiki/markdown-block-anchor.ts::createMarkdownBlockAnchor / resolveMarkdownBlockAnchor`（完整顶层块 + prefix/suffix 消歧，image-insert 同款）。
- 流式：/api/query 的手写 `ReadableStream` SSE 协议（`answer-delta`/`done`/`error` 事件）；LLM 侧用 `streamTextResponse`（`provider-registry.ts:204`，生产此前零消费者，本功能为首个）。
- 例图 asset：仿 `page_rendition_assets` + `/api/rendition-assets/[id]` 的 base64→URL 模式；图片路由复用 `ingest:image`。
- 块定位 DOM：`data-md-block-start/end`（`createRemarkSelectionBlocks`）——卡片按锚点 offset 挂在对应块下方。
- 并入正文：服务端由卡片锚点构造 **patch PendingAction preview**（operation 复用现有 `patch`，old=锚点块原文、new=锚点块+卡片内容），走现有批准 API 与 Saga，不新增 operation 类型。
- 证据：`POST /api/evidence` 已有；服务端批量入口 `record-evidence.ts`。

## 任务列表

### T1 数据层 + 证据类型

- Drizzle/`ensureTables` 新表 `explain_cards`：`id` PK、`subject_id` FK CASCADE、`page_slug`、`anchor_json`（PersistedMarkdownBlockAnchor）、`quote`、`section`、`content_md`、`status`（`'generating'|'ready'|'failed'|'merged'`）、`collapsed`、`created_at`/`updated_at`；索引 `(subject_id, page_slug)`。
- 新表 `explain_card_assets`：`id` PK、`card_id` FK CASCADE、`media_type`、`data_base64`、`created_at`。
- `db/repos/explain-cards-repo.ts`：create / get / listForPage / updateContent / setStatus / setCollapsed / appendImage / deleteCard；`deleteByPage(subjectId, slug)` / `movePage(subjectId, from, to)`。
- 生命周期挂点（先例：renditions/evidence）：`wiki/indexer.ts` 删除分支、`page-identity-migration.ts`（move，须在 indexTouchedPages 之前）、`subjects-repo.deleteWithContents` 显式清单、`/api/reset`。
- `contracts.ts::EvidenceKind` 增 `deep-explain-request`（negative/strong）——单一真实源加 META；`ExplainCard` 前后端契约类型入 contracts。

**测试**：repo 真实 SQLite（CRUD/级联/move/删页）；EVIDENCE_KIND_META 覆盖。

### T2 生成 API（同步流式）

- `POST /api/explain-cards`：auth+csrf+subject → body `{ pageSlug, selection: SelectionAnchorInput }` → 读 canonical 非 meta 页 → `createMarkdownBlockAnchor` 规范化（Reshape 拒绝，同配图先例）→ 建卡（status generating）→ SSE 流式返回 `{card-created(id)} / answer-delta / done / error`。
- LLM：新 task key `explain:card`（开放 namespace，缺省继承 defaults；`llm-config.example.json` 加示例节）。新 prompt 文件 `llm/prompts/explain-card-prompt.ts`：system（针对选中概念做定向深挖：补充说明/例题/案例，1–4 段，可用 KaTeX/mermaid，不复述原段落）+ user builder（languageDirective + 选区 + 锚点块原文 + 该页难点条目【先验 ⊕ 派生，D-4 接线：新 `profile/difficulty-io.ts::buildPageDifficulties(subjectId, pageSlug)`】+ 页面 title/summary）。走 `streamTextResponse`。
- 流末：`updateContent` 落卡、status ready；`recordEvidenceBatch` 记 `deep-explain-request`（anchor=section）；失败落 failed（卡片保留可重试）。
- 例图判定：先流末用一次小结构化调用判定 `needsImage + imagePrompt`？**不**——直接让卡片文本模型在末尾以约定标记行 `<!--image: ...-->` 声明（零额外调用，服务端确定性解析剥离标记），有则入队 T3 job。

**测试**：锚点规范化/拒绝路径（route 层单测仿 image-insert）；prompt builder（难点注入、零难点回落）；`buildPageDifficulties`（先验⊕证据派生，真实 SQLite）；标记行解析纯函数。

### T3 例图异步 job

- `contracts.ts::Job.type` 增 `'card-image'`；`services/card-image-service.ts` 注册 handler：params `{ cardId, subjectId, prompt }` → 复用 `ingest:image` 路由生图 → `appendImage` 落 asset + 卡片 content 追加 `![alt](/api/card-assets/<id>)` → 卡片不存在/已删时安全跳过。
- `GET /api/card-assets/[id]`：仿 rendition-assets（auth + base64 → Buffer + immutable cache 头）。
- worker-entry 注册 import。

**测试**：handler 幂等/卡片已删跳过（mock 生图）；asset 路由。

### T4 前端卡片 UI

- `selection-ask-button.tsx` 扩为双动作悬浮控件（追问 / 深入解释），复用现有定位与选区保持逻辑。
- 新组件 `components/wiki/explain-card.tsx` + `explain-card-layer.tsx`：按 `listForPage` 的卡片锚点 offset 匹配 `data-md-block-*` 块，把卡片渲染在对应块下方；流式增量渲染（消费 T2 SSE）；查看/收起（persist collapsed）/编辑（`PUT /api/explain-cards/[id]`，md 编辑器复用现有）/删除（确认后 `DELETE`）/重试；`merged` 态默认收起并标注。
- 锚点失配（页面已重写、resolve 不到块）：卡片降级为「未锚定」区显示在页尾，不静默丢失（spec C2）。
- 卡片 markdown 渲染复用 `renderMarkdown`（非 interactive）。

**测试**：锚点→块匹配纯函数（含失配降级）；组件层按项目惯例最小化（逻辑下沉纯函数）。

### T5 并入正文

- `POST /api/explain-cards/[id]/merge`：读卡 + `resolveMarkdownBlockAnchor` 重定位 → 构造 patch PendingAction preview（old=锚点块原文，new=锚点块 + 空行 + 卡片内容[剥 image 标记，例图引用保留为 `/api/card-assets/` URL？**否**——并入时例图转存 vault asset 随同一 changeset，卡片 asset 不留外链进真源]）→ 返回 actionId，前端走现有审批 UI。
- 批准回调后（前端确认 applied）：`setStatus('merged')`。
- 注意 C1：并入后正文与卡片不双活——merged 卡片只读收起。

**测试**：merge 端点的锚点重定位/陈旧路径；例图转存 changeset 构造纯函数。

### T6 e2e 验收 + 文档同步

- 真实验收：dev:all 起服务 → 选中段落 → 深入解释流式出卡 → 例图异步落图 → 编辑 → 并入正文批准 → vault diff 核对 → `page_evidence` 出现 `deep-explain-request` → `deriveConceptDifficulty` 派生结果随证据抬档（S2 全链路）。
- 文档：AGENTS.md（难点表条款的「P2 接线」句更新为已接线；新表/新 job/新 API 入模块 CLAUDE.md changelog）；`llm-config.example.json`。
- 合并：`--no-ff` + 合并后全量验证 + 干净上下文子代理评审（同 P1 流程）。

## 依赖与顺序

T1 → T2 → {T3, T4 并行} → T5 → T6。

## 执行偏差记录（实现时确认）

- D-P2-1（T5）：并入正文**不走 patch PendingAction**，改为直接 Saga（`updatePageInSubject`，忠实度护栏天然通过纯追加）+ 前端 armed 两步确认（先例：History revert / orphan-source 删除）。理由：① 卡片内容是读者已阅读、可能已编辑过的文本，不是需要人审的 LLM 即兴提案，审批流在此没有价值增量；② pending_actions 的 NULL-conversation 通道是 tag-batch 专用（repo 层强制 operation + 单活约束），扩通道的复杂度与收益不成比例。
- D-P2-2（T5）：并入时**剥离例图引用**而非 plan 原文的「转存 vault asset 随同一 changeset」——patch/update 的 PendingAction 与 direct 通道都没有 asset 条目入口，扩 payload 面大；例图价值在卡片阅读时已达成，merged 卡片保留原图可查，正文若需配图走既有 image-insert 流程。转存留作后续增强。
- D-P2-3（T2）：例图判定不用独立结构化调用，改为文末标记行协议 `<!--image: ...-->`（`parseImageDirective` 确定性剥离、容错），零额外 LLM 调用。
- D-P2-4（T4）：SSE parser 从 chat-interface 抽出为 `lib/sse-parser.ts` 单一实现（两个流式 route 共用）。

## 评审处置（独立评审：修复后可合并，无 Critical）

- 已修：I-1 并入的空行规整改为接缝局部（全局折叠会静默改写页面 code block 空行且忠实度护栏检不出）；I-2 卡片动作失败可见（`run()` catch → 卡片内错误行；生成入口 promise 不再裸挂）；Minor-1/2 剥例图覆盖行内形态、`parseImageDirective` 多标记全剥且不折叠卡片代码块；Minor-4 jobs-panel 补 `card-image` 文案。
- 记录不修：Minor-3 `PATCH/DELETE /api/explain-cards/[id]` 与 `/api/card-assets/[id]` 无 subject 归属校验（单用户本地应用 + rendition-assets 同口径先例；merge 因写 vault 而校验）；Minor-6 merge route 按错误消息映射状态码（文案改动会漂移，待错误类型化时一并收）；Minor-7 SSE route 未接 `request.signal`（断开后多消费一次 LLM 流属成本问题，卡片仍正确落库）。
- 偏差补记 D-P2-5：plan T4 的 failed 卡片「重试」动作未实现（当前删卡重选），留待后续。
- 偏差补记 D-P2-6（2026-09-03 已修）：T4 写的「删除（确认后 `DELETE`）」实现时漏掉了确认，垃圾桶一点即物理删卡片 + 图片资产且无撤销。补为与同卡「并入正文」一致的 armed 两步内联确认（点一次变红显示「确认删除？」、失焦复位、再点才删），Nick 在模态弹窗与内联 armed 之间选了后者。测试 `wiki/__tests__/explain-card-delete.test.tsx`。独立评审无 Critical/Important；已修 Minor：armed 时 `title` 同步为「确认删除？」。记录不修：① 触屏（iOS Safari 点按不聚焦 button）armed 后无 blur 复位，与并入按钮同款遗留、非本次回归，若要收口应仿 `finding-row` 的 `nextDeleteArmed` 在其他动作开始时一并复位；② 未测「armed 删除后点并入/编辑不触发删除」与「busy 时不可 arm」，回归概率低。

## 风险

- R1 锚点漂移：页面被 ingest/fix 重写后卡片锚点失配——`resolveMarkdownBlockAnchor` 的三级消歧 + T4 未锚定降级兜底，不做自动迁移（并入是终态出路）。
- R2 SSE 长连接生成超时：defaults timeoutMs 20min 富余；卡片文本 1–4 段体量小。
- R3 例图标记行协议被模型破坏：确定性解析容错（无标记=无图），不阻塞卡片本体。
