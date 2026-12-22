[根目录](../../CLAUDE.md) > [src](../) > **lib**

# `src/lib/` — 共享工具与契约

## 模块职责

存放**前后端共用**的小工具与类型定义。任何 `src/*` 模块都可以从这里 import。原则：**不依赖 Next.js runtime、不依赖 DB、不依赖 LLM**。

## 相关文件清单

| 文件 | 说明 |
|------|------|
| `frontmatter-colons.ts` | 只修复首个文件头中 ASCII 键后的全角冒号，解析失败时由服务端和编辑预览共用 |
| `ingest-studio.ts` / `contracts.ts` | 按来源区分网页重抓与断点续跑，校验预览轮次后生成里程碑，仅对明确命中的核查稿恢复历史范围，区分处理中和已保存。IngestPreview 仅携带所选正文及附件地址。首读按 subjectId、jobId 存在 sessionStorage。markdown-client 的 previewImage 模式禁用导航，只请求显式映射的图片，可由调用方提供带认证的只读组件 |
| `ingest-input.ts` | 仅整行合法 HTTP(S) 链接进入 URL 模式。含正文时识别为文本或 Markdown。自动入口可手动纠正，`ingest-draft.ts` 兼容旧草稿 |
| `ingest-files.ts` | 多文件采集的纯函数：`fileKey` 按 name/size/lastModified 去重，`appendSelectedFiles` 追加并保序去重 |
| `command-items.ts` | 命令面板快捷指令单一真实源：`buildPaletteCommands`、`parseCommandQuery`（`>` 指令前缀）与 `matchCommands`（按标题/关键词匹配，供 `command-palette.tsx` 消费） |
| `reading-notes.ts` | 阅读助手批注页签纯逻辑：`buildReadingNotes` 汇总本页高亮与未并入解释卡，`findNoteTarget` 按锚点解析定位目标块，`NOTE_FLASH_CLASS` 高亮闪烁 |
| `mastery-due.ts` | 复习到期纯文案/判定：`describeMasteryDue(dueAt, now)`，用于复习卡片与信息页签 |
| `health-snapshot.ts` | 校验并保留只读 `handledFindings`，要求处置任务、原始问题和真实终态。以主题 ID 与 finding ID 检查同一条记录不能同时挂在未解决和已处理列表 |
| `contracts.ts` 的桌面契约 | `SubjectAppearanceSchema` 约束主题图标与色板。`EditorSnapshot` 的版本覆盖原始整文件，`previousSlugs` 可选且只列能解析到此页的旧地址。`ExplainCardPatch` 区分带原页和编辑基准的保存与显式结束旧生成。并入接口所见基准取 `ExplainCard` 的 pageSlug 和 contentMd。`SourceListEntry` 不含正文，`SourceDetail` 单独提供文档、关系与活动任务 |
| `ingest-auth.ts` | 从当前重试的持久化事件取得挑战 ID。登录表单提交任务所属主题和用户确认的事件 ID，凭据只发给授权接口。 |
| `ingest-draft.ts` / `ingest-task-list.ts` / `ingest-phase.ts` | 按工作主题暂存可恢复字段，成功后仅清理未变的快照。任务携带归档 ID，本标签页恢复此前的复用回执，按真实事件推导阶段，重试与重新领取均从新一轮起算，大纲和分节也属于写作，合成终态与非文本 skillId 不提供阶段证据，尚无阶段时为 -1 |
| `contracts.ts` | **全应用领域类型单一真实源**：Subject/Wiki/Job/Source/Health/Changeset/Conversation，以及 PendingAction 与 Research run/candidate/approval/delivery/provenance 前后端契约 |
| `cn.ts` | `tailwind-merge + clsx` 合并器（`cn(...)`） |
| `stable-hash.ts` | 🆕 `fnv1a(text)`：同步、非加密的 32 位 FNV-1a（UTF-8 字节，8 位小写 hex）。用于 quiz 的跨会话身份——`crypto.subtle` 是异步的，而计算发生在 remark 插件的同步 transformer 里 |
| `slug.ts` | URL-safe slug 工具（与 `server/wiki/page-identity.ts` 配合） |
| `route-params.ts` | `wikiSlugFromPath` 从阅读和编辑路径逐段解码页面 slug，非 Wiki 路径返回 null |
| `path-display.ts` | 路径展示纯函数：安全解码 URL slug，并优先匹配页面元数据标题。同一批结果内，`distinguishPageTitles` 只给同主题同名文章补路径 |
| `contracts.ts` 中的 `ModelSettings` / `ModelEdit` / `ModelConnections` | 脱敏路由、单行修改与客户端连接状态。授权取消使用 ModelLoginState 返回终态 |
| `api-fetch.ts` | 全局模型设置免注入 subjectId。客户端 `fetch` 封装 + `useApiFetch()` hook（自动注入 `?subjectId`，POST 由调用方在 body 中显式带） |
| `math-delimiters.ts` | 🆕 数学定界符归一的**单一真实源**（`normalizeMathDelimiters` / `normalizeMathDelimitersWithStats`）。**必须保持零依赖**：它同时被 `'use client'` 的 `markdown-client.ts` 与服务端落库链路（Saga `createChangeset`、Subject ZIP 导入、repair 脚本）import，而后者跑在 worker / Route Handler 这类 Node 进程里——从 `markdown-client.ts` 取这个函数会顺带拉进整棵 React 组件树。抽离的唯一目的就是切断那条依赖边 |
| `markdown-client.ts` | 客户端 markdown 解析（供 hover peek 等轻量场景）；`createRemarkQuiz()` 按 blockquote 内**首个** `thematicBreak` 把 `[!quiz]` 切成问题段 / 答案段（语言无关，不依赖「答案：」这类会随 `wikiLanguage` 漂移的标记；**没有 `thematicBreak` 时不折叠是刻意设计，不是遗漏**——语言标记兜底只放在摄入侧 `server/wiki/quiz-separator.ts`，见 `docs/specs/2026-07-28-quiz-answer-separator-guard.md` 约束 C1），答案段包进 `data-quiz-answer` 容器、问题段文本 hash 写 `data-quiz-id`；`RenderOptions.interactive` 是正文交互块的能力接缝（`{ pageSlug, subjectSlug }`），**只有 Wiki 阅读页会传**（wikilink 的 `assumedKnown` 纠错入口已随 reshape 退役删除）；`[[subject:page]]` 跨主题语法的渲染镜像，跨主题链接 href 用 `?s=<subject-slug>` query；wikilink 扫描在**同一 parent 的兄弟序列**上进行而非逐 text 节点（别名里的 `$…$` / `**…**` / `` `…` `` 会被更早的插件切成独立节点，把 `[[` 与 `]]` 分开），`[[`…`]]` 之间的节点原样进链接 children（故公式在链接内照常渲染），**target 段必须完整落在起始节点内**否则不成链，不成链的 token 一律原样保留不吞；**token 内不得出现裸方括号、别名里不得含 `link`/`image` 系节点**——判据对齐提取侧 `server/wiki/wikilinks.ts` 的 `[^\[\]]+?`（行内代码除外，提取侧先 mask 它），链接图只按提取侧建，渲染侧更宽松就会造出健康检查永远发现不了的链接，`link` 还会渲染成非法的嵌套 `<a>`；不变量是**渲染侧成的链必须是提取侧的子集**（单向，反向的既有偏差不动）——见 `docs/specs/2026-09-12-wikilink-alias-inline-nodes.md`；已接入 `remark-gfm`，支持表格/删除线/任务列表/自动链接（所有共用 `renderMarkdown()` 的消费方一并获得该能力）；`img` 覆盖：`/api/assets/` 的图只输出 `srcSet="<地址> 2x"`（不输出 `src`），按像素的一半显示，地址带空白或首尾逗号时退回普通 `src`；`RenderOptions.interactive` 新增可选 `renderRichText`（默认复用 `renderQuizRichText`），供练习变体在无 React Query 依赖下渲染公式 |
| `tags.ts` | Tags 工作台纯分析：标签摘要/覆盖率/格式变体/组合筛选，以及 `buildTagReviewQueue` / `filterTagReviewQueue` 即时投影格式变体、非重复单次标签与未标记页面；不持久化 Review 状态 |
| `wiki-citation.ts` | Ask AI 来源纯函数：citation → 可点击 `/wiki/<slug>?s=` 路径、保存回答时的 current/cross Subject wikilink，以及**网页来源**侧的 `normalizeCitationUrl`（记录侧与解析侧必须共用同一把尺子）/ `isWebCitation` / `splitAnswerCitations`（混存数组 → `{wiki, web}`，同时是「不加迁移」的存量兼容层）|
| `chat-reference.ts` | 选取时记录文章或文件身份，`SelectionAnchorInput.sourceVersion` 可携带原始正文指纹。发送时生成同主题有界引用，过滤空摘录并限制最多 40 条。后端复核身份和标题 |
| `selection-text.ts` | 🆕 正文选区文本纯函数：`normalizeSelectionText`（trim/空→null）/`truncateForContext`（4000 字符上限）/`selectionRefId`（djb2 哈希去重）/`findNearestHeadingText`（`HeadingScanNode` 结构子集，供 `hooks/use-text-selection` 消费） |
| `search-snippet.ts` | 搜索片段纯函数：只解析 FTS 生成的受控 `<mark>` 对，返回普通/高亮文本段供 React 安全渲染；其他 HTML 与损坏标记保持普通文本 |
| `ask-ai-floating-panel.ts` | Ask AI 悬浮工作面纯逻辑：锚点定位、受控尺寸最小/最大约束、窗口变化时矩形回收、移动 Sheet 下滑关闭阈值 |
| `subject-nav.ts` | 🆕 subject 切换的可记忆路径判定与 query 拼接：`isRememberablePath`（`/wiki/*` / `/sources/*` 判定）/ `withSubjectParam`（`?s=<subject-slug>` 拼接） / `wikiPagePath`（嵌套 slug 逐段编码，保留 `/`）/ `wikiPageHref`（有主题 slug 时始终带 `?s=`） + 单测 |
| `subject-bootstrap.ts` | 🆕 `decideBootstrapSubject`：`SubjectsBootstrap` 的纯决策——`?s=` 深链接（**仅当参数相对上次处理值变化**）> 持久化选择 > general > 首个；返回 null 表示 no-op。守卫的是「切换 subject 时 store 先变、URL 仍是旧页 `?s=`」这个窗口。`consumedUrlSlug` 决定下一轮的「上次值」：`?s=` 未命中列表时**不记账**，否则新建 subject 后缓存过期窗口内深链接进入会永远追不上 |
| `subject-follow.ts` | 🆕 `decidePageSubjectSync`（页面自报 subject 与 store 不同才写，避免抖 cookie）/ `isRememberablePagePath`（`isRememberablePath` 基础上排除 `/wiki/edit/`）：`components/subjects/page-subject-sync.tsx` 的纯决策。「当前 subject」的事实源是服务端实际渲染的页面，不是 URL `?s=` 也不是持久化的 store |
| `ingest-task-list.ts` | 按 ID 合并任务，reused 区分在途和已完成复用，复用不派发新建事件。ingestFailure 只取当前尝试的失败摘要和手动取消标识，兼容只有 final 的回放 |
| `job-started-event.ts` | 客户端后台任务启动事件契约：必须携带 `jobId/type/label/queueStatus`；PendingAction workflow 映射真实 job 类型，ingest 专属 UI 用 `isIngestJobStarted` 过滤 |
| `error-format.ts` | 🆕 `describeErrorMessage(error)`：AI SDK `RetryError` 最后一次尝试自身 message 为空时，补上 `.lastError` 的 message/cause，避免真实原因丢失；`server/jobs/worker.ts` 与 `server/db/repos/jobs-repo.ts::failJob` 共用 |
| `i18n/messages/{en,zh-CN}.ts` | 桌面模式、调宽、历史导航、标签和本机布局复位的中英文文案 |
| `theme/read-theme-vars.ts` | 从 `document.documentElement` 读 CSS 变量（主题同步）。`theme-token-contract.test.ts` 检查靛蓝交互与品牌色分离，并核验两套主题的导航、按钮、纸面、纸签、选中项和任务状态文字对比度。四色高亮按纸面与文字的实际逐通道混合结果检查 |
| `block-anchor-resolve.ts` | 客户端 Markdown 块锚点定位，解释卡片与高亮复用 |
| `highlight-range.ts` | 可见文本投影及块内 quote/occurrence → DOM Range，跳过 KaTeX 隐藏 MathML |
| `highlight-geometry.ts` | Range rect 按行合成等高色带、命中判定；高亮覆盖层的纯几何内核 |
| `subjects-api.ts` | Subject CRUD 与 ZIP 导入导出的客户端 API 封装 |
| `research-brief-storage.ts` | 研究提示词的 sessionStorage 暂存（不落库）：`briefStorageKey` / `readStoredBrief` / `writeStoredBrief` / `clearStoredBrief` / `readStoredBriefStates`，全部 try/catch，隐私模式静默失效 |
| `reading-media.ts` | 阅读上下文在 KaTeX 渲染前包装媒体。保留块边界，链接内部不增加按钮，预览不获得判分能力 |
| `scroll-anchor.ts` | 位置补偿与 `SCROLLBAR_DRAG` 事件。拖动共享滑块只通知本次滚动区域。 |
| `reading-navigation.ts` | 侧栏续读地址、未读完筛选与摘要更新、一次性搜索目标传递。新标签用随机通道接收一次定位词，限制主题、slug 与 15 秒时限。查询词不进入地址与阅读记录 |
| `theme/graph-groups.ts` | 定义三组图谱标签色变量，图例与 Canvas 一致，独立于掌握度 |
| `reading-metrics.ts` | 页头与助手共用汉字、英文词计数。阅读分钟数按每分钟 250 个计数单位向上取整，仅用于估计 |
| `body-font-size.ts` | `readingCssValues` 和 `applyReadingPreferences` 统一正文排版。服务端根节点、已确认的偏好和设置预览共用字号、行距与正文宽度 |
| `device-appearance.ts` | 首屏脚本处理旧版明暗、系统跟随和本机减少动效。过渡、目录与图谱共用脚本端动效判定 |
| `workspace-shortcuts.ts` / `keyboard.ts` | 12 项按键定义驱动平台显示、无障碍提示和命令分发。普通 Esc 过滤输入法、修饰键、重复与已消费事件 |
| `workspace-settings.ts` | 设置和体检共享 `app-settings` 查询。工作台仅接收 `webSearchConfigured`，写入继续按修改字段提交 |
| `task-search.ts` | 共享本地化任务类型匹配，核对筛选和分页范围内的摘要漏项与状态差异 |
| `task-results.ts` | 从持久化结果提取页面身份，去重后通过所属主题现存内容页解析标题与跳转链接。研究候选状态与确认对话框共用文案，未知状态单列 |

## 对外接口（关键类型）

### `contracts.ts` 导出

`QuizBlockLocation` 与 `QuizVariant` 供选区之外的自愿练习使用。只有阅读页的单个测验块带位置和原文指纹，预览不授予换题能力。

`ReadingDestination`、`ReadingConnectionsData` 和 `ReadingFooterData` 表达先修、相关背景、应用、前后篇和带目标主题的关联阅读。

`ReadingLocationSchema` 保存段落原文起点、指纹、段内比例、章节 ID 和全页比例。`ReadingWriteSchema` 校验保存与确认操作。中途保存需主动滚动并可见 2.5 秒，已读需 30 秒及正文 98%。`ReadingList` 只包含 `ReadingSummary`，单篇 `ReadingDetail` 才含当前正文版本、带 revision 的位置及可选差异。

`WorkspaceSearchHit` 描述界面搜索结果。通过 `page.subjectId` 和 `page.slug` 区分同名结果，`subjectName` 用于显示，`subjectSlug` 交给 `withSubjectParam` 构造阅读地址。`snippet` 只经 `parseSearchSnippet` 分段渲染。

```ts
SubjectId      = string  // uuid 或 'subject-general' / 'subject-<uuid>' legacy 形式
Subject        { id: SubjectId, slug, name, description, createdAt, updatedAt }
WikiPage       { subjectId, slug, title, path, summary, contentHash, tags, createdAt, updatedAt }
WikiLink       { subjectId, sourceSlug, targetSubjectId, targetSlug, context }
Job            { id, type: 'ingest'|'lint'|'save-to-wiki'|'embed-index'|'curate'|'re-enrich'|'fix'|'research'|'research-import'|'image-insert'|'card-image', status, subjectId: SubjectId|null,
                 paramsJson, resultJson, createdAt, startedAt, completedAt,
                 leaseExpiresAt, heartbeatAt, attemptCount }
JobEvent       { id, jobId, type, message, dataJson, createdAt }
Source         { id, subjectId, filename, contentHash, parsedAt, metadataJson }
IngestResult   { pagesCreated: string[], pagesUpdated: string[],
                 linksAdded: number, commitSha: string }
WikiCitation  { pageSlug, excerpt, subjectSlug? }
WebCitation   { url, title }          // 联网来源：只有身份与标题，刻意无 excerpt
AnswerCitation = WikiCitation | WebCitation  // 判别字段 pageSlug / url，混存同一数组
UserMessageReference { subjectSlug, section, excerpt } & ({pageSlug, pageTitle?} | {sourceId, sourceTitle})
QueryResult    { answer, citations: WikiCitation[], webCitations: WebCitation[], savedAsPage }
LintFinding    { type, severity, pageSlug, description, suggestedFix }
EnrichedLintFinding { ...LintFinding, id, subjectId, subjectSlug }
RemediationAction { type: 'fix'|'curate'|'research'|'re-ingest'|'review-source', label, destructive:false, href? }
RemediationPlan { findingId, workflow, status, actions, reason, jobId? }
HealthSnapshot { ...LintLatestResult, remediations: Record<findingId,RemediationPlan>, recentOutcomes: Record<string,RemediationStatus> }
PostconditionScope { jobId, subjectId, createdSlugs, updatedSlugs, deletedSlugs, touchedSlugs, operationIds }
PostconditionFinding { type, severity, pageSlug|null, description, relatedSlugs? }
PostconditionReport { status: 'clean'|'residual', checkedAt, scope, residualFindings, semanticStatus, resolvedFindingIds?, verificationError }
ChangesetEntry { action: 'create'|'update'|'delete', path, content, contentEncoding?, auxiliary?, assetFor?, attachments? }
Changeset      { id, jobId, subjectId, subjectSlug, entries, preHead, postHead,
                 status: 'pending'|'applied'|'rolled-back' }
HistoryEntry   { id, sha, date, type: string, message, affectedPages: HistoryAffectedPage[], status: 'applied'|'reverted' }
HistoryAffectedPage { slug, action: 'create'|'update'|'delete' }
HistoryListInput/Result { slug?, limit? } / { entries }
HistoryDiffInput/Result { operationId } / { operationId, status, affectedPages, diff }
Conversation   { id, subjectId, title, createdAt, updatedAt }
ConversationMessage { id, conversationId, role: 'user'|'assistant', content, references: UserMessageReference[]|null, citations: AnswerCitation[]|null, createdAt }
MetadataPatchInput { slug, title?, summary?, tags?, aliases? }
LinkEnsureInput { sourceSlug, targetSubjectSlug?, targetSlug, oldString, displayText?, mode:'link'|'unlink'|'retarget' }
PendingActionOperation = 'create'|'update'|'patch'|'delete'|'move'|'reenrich'|'metadata-patch'|'link-ensure'|'history-revert'|'workflow-reenrich-start'|'workflow-research-start'|'workflow-image-insert-start'|'workflow-cancel'|'tag-batch'
PreviewChangeInput { operation, payload } // discriminated union；Query 只提交预览，不持有真实写工具
MovePageInput { slug, newSlug } // 当前 Subject canonical 页面身份迁移
WorkflowStatusResult { found, job: null|{ jobId,type,status,cancelled,createdAt,startedAt,completedAt,attemptCount } }
SelectionAnchorInput { quote, section, blockStart, blockEnd } // canonical-only（sourceKind 已随 reshape 退役删除）
PersistedMarkdownBlockAnchor { start, end, markdown, prefix, suffix, quote, section }
PersistedTextRangeAnchor { block: PersistedMarkdownBlockAnchor, quote, occurrence }
ExplainCardStatus = 'generating'|'ready'|'failed' // 并入成功后仅删除匹配版本
HighlightColor = 'orange'|'yellow'|'blue'|'green'
ImageGenerateInput { prompt, alt, aspectRatio?, style? }
WorkflowPreviewInput { operation:'workflow-reenrich-start'|'workflow-research-start'|'workflow-image-insert-start'|'workflow-cancel', payload }
ResearchRunView { id, subjectId, researchJobId, origin, status, version, findings, candidates, approval, verificationLintJobId, ... }
ResearchCandidateView { ...ResearchCandidateSnapshot, decision, delivery }
ResearchCandidateDeliveryView { status, sourceId, ingestJobId, operationIds, touchedPages, commitSha, attemptCount, error }
researchProvenance job param { runId, approvalId, candidateId } // 仅服务端注入 child Ingest params
```

> **扩展规则**：
> - 任何需要跨 server/client 共享的类型，都应定义在这里而非 server 某处；
> - 不要 import `server/*` 或任何 node-only 包（这里可能被 client bundle 打包）。

#### Health finding 与处置契约（Phase 2A）

- `EnrichedLintFinding.id` 是 64 位小写 SHA-256 hex，由 `server/services/finding-identity.ts` 统一生成：确定性与旧记录走 v1 描述哈希；经校验的语义 finding 走 v2 结构化元组（missing-crossref 的 source/target、coverage-gap 的 target、contradiction 的排序引文对）。
- 新 lint 快照写入和历史快照读取都调用同一 identity 算法；读取时不信任 JSON 内已有 ID，并按计算后的 ID 去重、保留首次出现顺序。因此排序、筛选、序列化和旧快照补算不会改变 ID；v1 描述变化会形成新身份；v2 身份不受 description 改写影响。
- `RemediationStatus` 为 `fixed | queued | awaiting-approval | skipped | failed`；`RemediationPlan` 由服务端提供 workflow、状态、原因、动作和可选关联 `jobId`，客户端不得按 finding type 猜测替代动作。
- `RemediationAction.destructive` 当前恒为 `false`。`delete-source` 不属于通用 action union；orphan-source 删除继续走专用 API 与二次确认。
- `HealthSnapshot` 扩展 `LintLatestResult`：`remediations` 以当前 finding ID 索引逐条 plan，`recentOutcomes` 记录已从新快照消失的近期处置结果；`RemediationContext` 用 `{ lintJobId, findingIds, action }` 把任务绑定到来源快照和 subject 范围。

#### Research 批准与 provenance 契约（Phase 2C）

- `ResearchRunStatus` 覆盖 `awaiting-approval/awaiting-ingest/importing/verifying/completed/partial/failed/dismissed/empty`（`awaiting-ingest`：候选已取文，等用户确认后入队一个多源 ingest job）；`ResearchCandidateIngestStatus` 新增 `fetched` / `auth-required` / `skipped`，delivery `error` 在 auth-required 时附 `status` 与 `authOrigin`；`IngestResult.pagesBySource` 记多源 job 逐 source 的页归属；run view 是审批、导入和验证 UI 的唯一事实源，discovery job result 只以 `runId` 作为权威定位，兼容摘要不参与批准。
- candidate ID 由 run + normalized URL 稳定派生；批准只提交 ID、expectedVersion 与 idempotency key，不提交 URL。`ResearchApiError` 可携带当前 run 供 stale/幂等冲突恢复。
- delivery view 暴露安全 lineage（source/child job/operation/touched page/commit）和脱敏错误，不暴露 claim token、lease 或原始敏感异常。
- `researchProvenance` job param 只允许 Research coordinator 写入 child Ingest；公共 `/api/ingest` contract 不接受该字段。

`contracts.ts` 中 `ReadingPreferences` 定义字体、字号、行距和目标宽度。`AppSettingsSchema` 校验设置入参，`WorkspaceSettingsSchema` 约束工作台读取结果。`TaskSummary` 区分排队、运行、完成、失败、取消及需登录标志，`TaskOverview` 是全局摘要，`TaskPage` 提供游标和可选的直接定位记录。

### `api-fetch.ts`

约定所有客户端 HTTP 调用都通过它，以统一错误处理与 auth：

```ts
// 通用版（适合 SSR / 没有 subject 的场景）
apiFetch<T>(path: string, init?: RequestInit): Promise<T>
// - 默认 credentials: 'include'
// - 如果响应 !ok，抛带 status/body 的 Error

// 客户端组件首选：自动注入 subjectId
useApiFetch(): typeof apiFetch
// - GET 自动在 URL 上注入 ?subjectId=<currentSubjectId>
// - SUBJECT_AGNOSTIC 路径用 exact + prefix 双匹配自动跳过注入
//   覆盖 /api/subjects/[id] / /api/jobs/[id] / /api/jobs/[id]/events 等
// - POST/PUT/PATCH 由调用方在 body 中显式带 subjectId（防止隐式注入到不该带的字段）
```

### `cn.ts`

```ts
cn(...classValues) = twMerge(clsx(...))
```

所有组件写法：`<div className={cn('base', isActive && 'active', props.className)} />`。

## 扩展指南

- **新增工具**：只添加"纯函数"。一旦需要访问 `process.env` / fs / DB / LLM，就该放到 `src/server/*`。
- **新增共享类型**：放 `contracts.ts`；若已庞大，可拆为 `contracts/<domain>.ts` 并在 `contracts/index.ts` re-export。
- **主题相关**：CSS 变量定义在 `src/app/globals.css`，读取走 `theme/read-theme-vars.ts`。

## 测试与质量

- 建议单测：`slug.ts` 的各种输入（空串、全空白、Unicode、超长）。
- `api-fetch`：错误体非 JSON 的降级路径。

## 常见问题 (FAQ)

- **为什么 slug 工具在 lib 和 server 都有？**
  - `lib/slug.ts` —— 客户端也需要的纯字符串工具（如搜索输入框预览）。
  - `server/wiki/page-identity.ts` —— 需要感知 vault 路径规则、与文件系统约定绑定的服务端版本。
  保持两处语义对齐；必要时合并到 `lib/` 再在 server 层扩展。

## 相关文件清单

```
src/lib/
├── contracts.ts            # 领域契约，含 WorkspaceSearchHit
├── ingest-input.ts         # 采集类型识别与纯链接校验
├── ingest-draft.ts         # 包含自动入口的单标签页草稿
├── health-snapshot.ts      # 可执行与只读体检条目解析
├── ingest-verification.ts  # 按检索和自检范围生成时间线消息
├── route-params.ts         # 解码动态路径和阅读或编辑页身份
├── cn.ts                   # 类名合并
├── slug.ts                 # URL-safe slug
├── path-display.ts         # 安全解码路径 slug 并解析页面展示标题
├── api-fetch.ts            # 客户端 fetch 封装
├── markdown-client.ts      # 客户端 markdown 渲染
├── reading-media.ts / reading-metrics.ts  # 媒体与阅读估时
├── tags.ts                 # 标签目录、组合筛选与 Review 清理队列纯分析
├── chat-reference.ts       # Ask AI 用户消息的文章与文件引用
├── selection-text.ts       # 🆕 正文选区文本纯函数（归一化/截断/id/最近标题）
├── tool-activity.ts        # 工具活动语义图标键、纯文本日志与参数脱敏（只显示 slug/字段名/mode，不泄露值或锚点）
├── job-started-event.ts    # 客户端后台任务启动事件的真实 type/label/queueStatus 契约
├── error-format.ts         # 🆕 describeErrorMessage：补全 RetryError 丢失的真实原因
└── theme/
    └── read-theme-vars.ts  # 读取 CSS 变量
```

### 采集核查文案

`verificationMessage` 只翻译带有完整可识别字段的事件。检索命中数按去重查询计算，引用数按这一页采用的网址计算。检索后未采纳修改时仍展示检索、命中和本轮新增引用数。以上数字都无法推断正文改了几处。

## 变更记录 (Changelog)

| 日期 | 变更 |
|------|------|
| 2026-12-22 | 三档体验改进（P0–P2）：新增 `command-items.ts`、`reading-notes.ts`、`mastery-due.ts`、`ingest-files.ts`；`subject-nav.ts` 新增逐段编码的 `wikiPagePath` / `wikiPageHref`，修复嵌套 slug 复习链接；`markdown-client.ts` 的 `interactive` 新增 `renderRichText` 供练习变体渲染公式。spec 见 `docs/specs/2026-12-22-ux-improvements.md` |
| 2026-12-20 | ingestRetryLabel 按开始事件中的 sourceKind 识别可续跑来源，不从文件名推断。 |
| 2026-12-20 | 首页与详情共用可选阶段判定，历史任务不推断已执行的核查。 |
| 2026-12-20 | 区分手动续跑、认证续跑和自动重试。重领后若轮次缺失或不匹配则隐藏旧动态，收到新一轮开始事件也会重置阶段。旧事件不推定可选步骤已执行。 |
| 2026-12-20 | 实时采集新增预览契约和双语文案。长文完成摘要后推进到规划，完成的合成事件不补造阶段。 |
| 2026-12-17 | 新增并入前卡片冲突和并入后保留卡片的中英文反馈。 |
| 2026-12-17 | 文件头全角冒号修复由前后端共用。 |
| 2026-12-17 | 统一 JobStreamEvent 与研究候选状态文案。分节与大纲事件计入写作阶段，忽略异常的 skillId 与合成结束标记。 |
| 2026-12-17 | 增加任务首屏双向核对，类型名复用中英文词表。 |
| 2026-12-17 | 补充独立问答草稿与引用满额提示的双语文案。 |
| 2026-12-17 | 选区加入原始正文版本，恢复旧草稿时无版本仅保留摘录。 |
| 2026-12-17 | 共享滚动条只向本次操作的容器发拖动事件。 |
| 2026-12-17 | 编辑快照可附同一主题的旧路径，版本依然绑定规范路径。 |
| 2026-12-17 | 卡片契约增补编辑基准和服务端计算的可恢复状态。 |
| 2026-12-17 | URL 授权提交携带确认时的事件 ID。 |
| 2026-12-17 | 补测高亮下的正文字色及任务状态在选中行、画布和面板上的可读性。 |
| 2026-12-17 | P6 补齐排版、设备外观、脱敏设置与任务契约，统一快捷键。空地址 Markdown 图片只保留替代文字。 |
| 2026-12-17 | P5 增加主题标识、整文件编辑版本、来源详情和体检处置明细契约。采集可改类型，任务区分取消与失败，补齐双语文案。 |
| 2026-12-17 | P4 增加搜索预览、跨标签定位、结构标签色和可区分的问答引用契约，补齐中英文。 |
| 2026-12-17 | 增加跨设备阅读契约、入口选择与正文定位、确认变更及学习路线的双语文案。 |
| 2026-12-16 | 增加 ReadingFontSchema 和 18px 缺省字号、媒体块包装、阅读估时及中英文交互文案。正文链接显式带原主题。 |
| 2026-12-16 | 新增工作台布局文案，扩展主题色对比度断言。 |
| 2026-12-16 | 补充来源标题、采集表单暂存、目标主题、队列阶段和中英文交互文案。 |
| 2026-12-16 | 新增重复采集状态与显式重采的双语文案。 |
| 2026-12-16 | 传递测验块位置与指纹，添加双语换题、自评失败提示。 |
| 2026-12-16 | 阅读关系类型和四类导航的中英文文案。 |
| 2026-12-16 | 自检文案区分未发起外部检索和未取得资料，不推断核实结果。 |
| 2026-12-15 | 增加中英文核查范围文案，旧事件保留原始消息。 |
| 2026-12-12 | 增加界面搜索结果契约与阅读、编辑共用的路径提取，更新探索、采集、阅读、管理和弹层中英文文案。 |
| 2026-12-12 | Models 中英文提示补充自定义技能的模型优先级。 |
| 2026-12-12 | 补齐 Models 取消前已连接和配置占锁的中英文提示。 |
| 2026-12-12 | 新增 Models 视图、连接和授权状态契约，补齐中英文文案与全局 API 路径。 |
| 2026-12-02 | `markdown-client.ts` 新增 `img` 覆盖：`/api/assets/` 的图只输出 `srcSet="<地址> 2x"`、**不输出 `src`**（`src` 算一个 1x 候选，1x 屏幕会选它，图就按整像素宽显示），浏览器按像素的一半作为固有尺寸；站外图片不动。示意图入库时已缩到长边 640，靠这条显示成约 320 宽。所有 `renderMarkdown()` 消费方一并生效。见 `docs/specs/2026-12-02-figure-trim-whitespace.md` 第二轮 |
| 2026-09-16 | `math-delimiters.ts` 的 `$$` 保护区分支新增**形态 A 重铺**：跨行 `$$` 块任一围栏行带内容（`$$\begin{aligned}` / `\end{aligned}$$`）→ 重铺为首尾独占行，容器前缀复用 `layoutDisplay` 剥/铺，混合前缀拒绝计 `skipped`；`MathDelimiterStats` 新增 `reflowed`（与 `replacements` 分计，两种模型抖动各自可观察）；新增 `describeMathStats` 供落库日志 / ZIP 导入 / repair 报告共用同一措辞。根因：remark-math 把开栏 `$$` 同行文字当 meta 丢弃、闭合不独占行则块开到文末——`cramers-rule-and-adjugate` 后半篇因此被吞进一个 katex-error（2026-09-16 实测）。**刻意不动**单行 `$$…$$`（此管线按行内渲染、`\tag` 等 display 专用命令在其中报错，记为已知边界）与行首带正文的跨行 `$$…$$`（合法行内公式）。`contracts.ts::LintFinding['type']` 加 `'malformed-math'`；`health-snapshot.ts` 类型集合同步。spec 见 `docs/specs/2026-09-16-math-fence-reflow-and-lint.md` |
| 2026-09-15 | `normalizeMathDelimiters` 原样迁到零依赖的 `math-delimiters.ts`（`markdown-client.ts` re-export，既有 import 路径与 16 个既有测试不变），并新增同一趟扫描的计数版 `normalizeMathDelimitersWithStats`——报告「改了多少处」必须来自归一自身那趟扫描，另写探测函数必然与保护区规则漂移。**渲染端一字未改**：`math && !selectionBlocks` 的门控保留，阅读页正文仍不归一（C1 的判断继续有效）；改的是下面那句一直没兑现的承诺——归一改由落库侧（Saga `createChangeset` + ZIP 导入）执行，vault 里因此不再存在渲染管线认不出的定界符。顺带记一条实测结论：`\text{第 \(m\) 行}` 里的 `\(` 是 KaTeX 合法写法（与 `\text{第 $m$ 行}` 产出完全相同的 MathML），既有的「已有公式区原样拷贝」**不是保守而是必需**，不得为消灭残留而放宽。spec 见 `docs/specs/2026-09-15-math-delimiter-write-side-normalization.md` |
| 2026-09-12 | `markdown-client.ts` 的 wikilink 扫描从「逐 text 节点」改为「同一 parent 的兄弟序列」：remark-math 刻意排在它之前，别名里的 `$…$` 会把 `[[` 与 `]]` 切进两个 text 节点，旧扫描器整条漏掉、token 字面漏进正文。`WikiLinkNode` 随之去掉写死的 `data.hChildren`、改带真 `children`（`mdast-util-to-hast` 的 unknown handler 走 `state.all()` 递归转换、再由 `applyData` 用 `hName` 改标签），别名里的公式/粗体/行内代码因此在链接内照常渲染。**`collectPlainText()` 必须显式跳过 `wikiLink`**——它现在有 children 了，不挡住的话所有含链接的题目 `data-quiz-id` 会集体改值，存量 `page_evidence` 按旧 id 归档的「答对过」全部失配。target 段被切碎或解析为空时不成链且**原样保留**（旧实现会把 `[[\|x]]` 这类 token 静默吞掉）。评审又逼出一条：跨节点扫描一度把守卫放宽成只挡 `[[`，而提取侧正则拒绝 token 内**任何**方括号——`[[a]b]]` 因此在页面上成了一条指向 `/wiki/ab` 的可点链接而链接图里没有它（broken-link 永远查不到），别名里的 markdown 链接还会被裹成非法的嵌套 `<a>`。现收敛成一条判据（裸方括号 + `link`/`image` 系节点一律不成链，行内代码放行因为提取侧 mask 它），并以「渲染侧成的链必须是提取侧子集」的单向不变量测试钉住。spec 见 `docs/specs/2026-09-12-wikilink-alias-inline-nodes.md` |
| 2026-09-12 | `contracts.ts::PostconditionReport` 新增**可选** `resolvedFindingIds?: string[]`（确定性复检判为已解决的 finding 稳定 ID）。刻意可选：早于该机制的历史 job result 里没有这个字段，而 `remediation-status::readCompletedWriteOutcome` 对历史 result 有严格形状校验，必填会让旧记录整条解析失败。spec 见 `docs/specs/2026-09-11-crossref-postcondition-determinism.md` |
| 2026-09-07 | 研究提示词流程：`contracts.ts` 的 `ResearchRunStatus` + `awaiting-ingest`、`ResearchCandidateIngestStatus` + `fetched/auth-required/skipped`、`IngestResult.pagesBySource`、`WorkflowResearchStartInput` + `brief/webSearch`、`PendingActionPreview.research`、`PendingActionResearchOverride`；`research-plan.ts` 新增 `MAX_RESEARCH_BRIEF_LENGTH=4000`（route/service/弹窗共用）；新增 `research-brief-storage.ts`。spec/plan 见 `docs/{specs,plans}/2026-09-07-research-brief-dialog.md` |
| 2026-09-03 | `markdown-client.ts` 新增 `normalizeMathDelimiters`：`math:true` **且未开 `selectionBlocks`** 时在源码字符串层把 LLM 常吐的 `\[…\]` / `\(…\)` 归一成 remark-math 唯一认得的 `$$…$$` / `$…$`（覆盖解释卡片、Chat；阅读页正文因 `selectionBlocks` 依赖原文 offset 而**刻意不归一**，归一会改变字符串长度让选区错位）。单趟扫描：替换产物不二次扫描、无正则回溯；`\[…\]` 独占成行才出块级 `$$`，行内保持行内以免撕裂列表/引用/表格；围栏/行内代码、已有 `$` 公式、`\\` 转义对原样拷贝；未闭合定界符起原样保留（流式）。评审处置与取舍见 `docs/specs/2026-09-03-math-delimiter-normalization.md` |
| 2026-09-03 | 新增 `subject-follow.ts`：页面自报 subject 的纯决策。第二个根因：无 `?s=` 的 URL 服务端按 cookie 判 subject，cookie 只反映最后一次切换，Back / 刷新回到历史 URL 就落到「位于另一个主题」提示页；而 `useSwitchSubject` 离开时按 **store** 记忆页会在 store 与页面不一致时把 A 的页记到 B 名下，恢复时再撞同一提示页。修法：阅读页/来源页渲染 `PageSubjectSync` 自报 subject → store/cookie/记忆页跟随；服务端 `page-subject-fallback.ts` 在 cookie subject 缺页且唯一命中时直接渲染；store 迁移 v7 清空旧记忆。spec/plan 见 `docs/{specs,plans}/2026-09-03-page-declared-subject.md` |
| 2026-09-03 | 新增 `subject-bootstrap.ts::decideBootstrapSubject`：把 `providers.tsx::SubjectsBootstrap` 的对齐决策抽成可单测纯函数，并加「`?s=` 仅在变化时覆盖」守卫。根因：切换 subject 时 `setCurrentSubject` 同步先行、`router.push` 异步后到，effect 因 store 变化重跑却读到旧页 URL 的 `?s=<旧 subject>`，把 store（连同 cookie）改回旧 subject——侧栏目录与正文因此各显示一个 subject，直到 `subjects` 查询重拉才对齐 |
| 2026-09-01 | P3 reshape 退役：删除 `page-view-preference.ts`；`SelectionAnchorInput` 收窄 canonical-only（`sourceKind` 字段删除）；`RenderOptions.interactive` 去掉 `assumedKnown`（wikilink 纠错入口全链删除）；`StylePrefs`/`UserProfileDTO` 类型保留（/api/profile 仍返回历史 stylePrefs）。见 `docs/plans/2026-09-01-reshape-retirement-p3.md` |
| 2026-08-03 | Ask AI 联网来源：`contracts.ts` 新增 `WebCitation` 与 `AnswerCitation`（**判别字段 `pageSlug` / `url`，两类条目混存同一个 `messages.citations_json` 数组**——该列本就是 role-aware 证据 blob、repo 只校验 `Array.isArray`，故不加列不写迁移，存量行解析逐字节不变）；`QueryResult` 增 `webCitations`；`wiki-citation.ts` 新增 `normalizeCitationUrl` / `isWebCitation` / `splitAnswerCitations`。`normalizeCitationUrl` 放 lib 而非服务端是因为**记录侧（`query-tools` 存搜索结果）与解析侧（`citation-extract` 读答案）必须共用同一把尺子**，两边漂移会让真实来源因末尾斜杠/host 大小写/句末标点这类无意义差异对不上。spec/plan 见 `docs/{specs,plans}/2026-08-03-ask-ai-web-sources-and-tooltip.md` |
| 2026-07-28 | `tool-activity.ts` 新增 `jobStageIcon(eventType)`：按事件类型前缀派生阶段图标（ingest→import / lint→scan-search / curate→folder-tree / fix→wrench / reenrich→sparkles / save→file-plus / research(-import)→globe / `job:cancelled`→stop / 其余 circle-dot），并把 `ToolActivityIconName` 扩到 28 个键。**刻意复用工具图标的同一套键**而非另起一套——日志时间线里工具行与阶段行混排，两套图标体系必然又长回「视觉割裂」；`job-log.ts` 的 `JobLogLine` 随之增加 `icon`（有 tool 取工具图标，否则取阶段图标），把图标决策留在可单测的纯函数层。**`agent:*` 不按前缀走而是拆三态**（`run-started`→circle-play / `step`→bot / `run-completed`→circle-check，其余 agent 子事件回退 bot）：实测一个 Ingest job 里 agent 事件占 1150/1154，只给一枚图标的话整列日志退化成同一个符号，读不出节奏；拆开后实测分布 400/379/379。run-completed 用中性灰 CircleCheck，与 job 级成功态的绿色裸 Check 分属两个层级 |
| 2026-07-27 | `contracts.ts`：`RemediationPlan` 新增可选 `runId`（只在服务端确实读到持久化 Research run 时出现，供 finding 行内审批入口免去一次 `GET /api/jobs/:id`）；`research-plan.ts` 新增 `MAX_RESEARCH_BATCH_JOBS=10`——放在 lib 是因为服务端校验与工具栏计数必须共用同一个上限，两端漂移会让「研究 (10 / 23)」和 400 拒绝对不上。spec/plan 见 `docs/{specs,plans}/2026-07-27-research-batch-per-topic-jobs.md` |
| 2026-07-27 | `contracts.ts`：`MasteryVerdictLite` 新增 `dueAt`（与 `expiresAt` 同规格、同只在 `mastered` 时非空，决策 4 两级语义的另一半）；新增 `MasteryDueEntry` / `MasteryDueResult` 供 `GET /api/mastery?due=1` 与 Dashboard 复习区块共用。spec/plan 见 `docs/{specs,plans}/2026-07-27-mastery-model-tuning.md` |
| 2026-07-26 | `markdown-client.ts` 的 `interactive` 加 `assumedKnown?`，`a` 覆盖据此挂 E3 纠错入口（比对 subject）；`theme/read-theme-vars.ts` 的 `ThemeSnapshot` 补 3 个 `mastery*` 字段。spec/plan 见 `docs/{specs,plans}/2026-07-26-known-concept-map-surfaces.md` |
| 2026-07-26 | 新增 `stable-hash.ts::fnv1a`；`markdown-client.ts` 新增 `createRemarkQuiz()`（排在 `selectionBlocks` **之后**——它会插入没有 `position` 的包装节点）与 `RenderOptions.interactive` 能力接缝；`contracts.ts` 新增 `EvidenceKind` / `EVIDENCE_KIND_META` / `STYLE_BEARING_EVIDENCE_KINDS` / `MasteryState` / `MasteryVerdict(Lite)`——**证据类型枚举是两份 spec 共用的单一真实源，不得各自扩充**。spec/plan 见 `docs/{specs,plans}/2026-07-26-mastery-evidence-model.md` |
| 2026-07-18 | `tool-activity.ts` 将 emoji 映射改为稳定语义图标键，worker 事件只写可复制纯文本；`markdown-client.ts` 为 callout 注入 Lucide 图标并在渲染期兼容剥离历史标题 emoji，不改写 vault |
| 2026-07-17 | `ask-ai-floating-panel.ts` 新增桌面工作面 resize 尺寸约束与视口矩形适配，保证右/下/双轴调整及窗口变化后仍完整可操作 |
| 2026-07-17 | contracts 新增 `UserMessageReference`（含可选页面标题快照）与 `ConversationMessage.references`；`chat-reference.ts` 统一把发送 Passage 绑定到当前 Subject/page，供用户消息即时展示和持久化恢复 |
| 2026-07-17 | contracts 新增结构化选区、持久化 Markdown 块锚点、图片请求、`workflow-image-insert-start` 与 `image-insert` job；job-started event 保留真实图片任务类型 |
| 2026-07-16 | 新增 `path-display.ts::displayTitleForSlug`，为面包屑安全解码 URL slug 并兼容页面标题匹配 |
| 2026-07-16 | `tags.ts` 新增即时 `TagReviewQueue`：格式变体按使用次数、标准 kebab-case、名称稳定选择推荐目标；变体与 singleton 去重，补充未标记页、问题计数和跨分区搜索 |
| 2026-07-16 | 新增 `job-started-event.ts`：统一 ingest/re-enrich/research/save-to-wiki 的启动事件元数据，禁止全局 tracker 与 Ingest UI 按 jobId 猜类型 |
| 2026-07-14 | 页面身份迁移 Phase 3D：contracts 新增 `MovePageInput`、PendingAction `move` 与 Changeset `movedFromPath/auxiliary` marker；tool activity 只摘要旧新 slug |
| 2026-07-14 | Workflow 控制 Phase 3C：contracts 新增脱敏 workflow status 与三类 preview 输入/operation；tool activity 新增 status/start/cancel 安全摘要，旧 `wiki.reenrich` 改 Planning 语义 |
| 2026-07-14 | History 工具 Phase 3B：contracts 新增 History list/diff/revert 工具契约，并把 PendingAction operation 扩展到 `history-revert`；不改变既有 HistoryEntry JSON |
| 2026-07-14 | 跨 Subject 只读 Phase 3A：contracts 新增跨主题工具输入输出与可选 `WikiCitation.subjectSlug`；`wiki-citation.ts` 统一聊天跳转和 Save-to-Wiki wikilink 序列化；旧 citation JSON 继续兼容 |
| 2026-07-14 | contracts 新增 Research run/finding/candidate/approval/delivery/provenance 行与 view 契约、API error code、`research-import` job type；candidate ID 批准与服务端注入 Ingest lineage 取代客户端 URL 直提交流程 |
| 2026-07-13 | contracts 新增 metadata/link 窄写输入结果，并把 PendingAction operation/preview 扩展到 `metadata-patch` / `link-ensure`；tool-activity 增加两种工具的安全摘要，metadata 值与链接锚点不进入活动日志 |
| 2026-07-12 | Health 修复闭环 Phase 2A：`EnrichedLintFinding` 增加稳定 `id`；新增 `RemediationStatus / Workflow / Action / Plan / Context` 与 `HealthSnapshot` 共享契约，彻底移除数组位置身份语义 |
| 2026-04-22 | 初始化 |
| 2026-04-25 | Subject：contracts 增加 `Subject` / `SubjectId` 与 `subjectId` 字段；`useApiFetch()` hook 自动注入 subjectId；markdown-client 跨主题 `?s=` href |
| 2026-06-22 | contracts 新增 `HistoryEntry` / `HistoryAffectedPage` 类型（⑥ 版本历史/diff）|
| 2026-06-22 | contracts 新增 `Conversation` / `ConversationMessage` 类型（⑦ 对话持久化 + 多轮记忆）|
| 2026-06-22 | contracts 加 `WebSearchProviderSchema/WebSearchApiKeySchema/WebSearchMaxResultsSchema` + 默认值 + `WebSearchProvider` 类型；`AppSettings`/`AppSettingsSchema` 加 `webSearchProvider/webSearchApiKey/webSearchMaxResults`（⑨ verifier 联网核查搜索后端配置）|
| 2026-06-23 | `Job.type` 移除 `'merge'|'split'`，新增 `'curate'`（merge/split 内化为 curate 子步骤，不再是独立 job 类型）；`AppSettings` 加 `agentAutoCurate: boolean`（默认 true，控制 ingest finalize 后是否自动入队 curate scope:'pages'）|
| 2026-06-28 | 对话触发 Re-enrich：新增 `tool-activity.ts`（`toolActivityIcon/toolActivityVerb/summarizeToolArgs` 纯函数，client + query route 共用单一源，支持 `wiki.reenrich` 映射 ✨/Re-enriching）|
| 2026-06-27 | Cognitive Lens：contracts 加 `StylePrefs`（+ 4 个枚举别名 Lens{ReadingLevel,Verbosity,ExampleDensity,Formality}）与 `UserProfileDTO`（client 侧纯类型；server zod 真源在 `server/profile/style.ts`，由该处编译期双向断言守卫两者一致）|
| 2026-06-30 | `tool-activity.ts` 补 `wiki_create`(➕)/`wiki_delete`(🗑) 工具名→图标/动词映射，供对话创建/删除页面工具的 chat UI 活动展示 |
| 2026-06-30 | 新增 `selection-text.ts`（选区文本归一化/截断/id 派生/最近标题提取纯函数 + `HeadingScanNode`），供选中正文文本悬浮追问按钮使用；spec/plan 见 docs/superpowers/{specs,plans}/2026-06-30-selection-ask-floating-button* |
| 2026-06-30 | `tool-activity.ts` 补 `wiki_merge`(🔗)/`wiki_split`(✂️) 映射，供 curate tool-loop 工具活动的 chat UI 展示 |
| 2026-06-30 | `tool-activity.ts` 补 `wiki_update`(✏️) 映射，供 fix tool-loop 工具活动展示 |
| 2026-07-09 | 新增 `error-format.ts::describeErrorMessage`，修复 AI SDK `RetryError` 最后一次尝试 message 为空时真实原因丢失的问题（`server/jobs/worker.ts` + `server/db/repos/jobs-repo.ts::failJob` 接入） |
| 2026-07-09 | `markdown-client.ts::renderMarkdown()` 接入 `remark-gfm`，支持表格/删除线/任务列表/自动链接；供 Ask AI 表格渲染使用，所有共用该函数的消费方（chat、Wiki 阅读页正文、source-viewer 等）一并获得该能力 |
| 2026-07-12 | contracts 新增 Fix / Curate 写后定向校验共享契约：`PostconditionScope` / `PostconditionFinding` / `PostconditionReport`，供 Service resultJson、SSE 与 Health UI 共用 |

---

_生成时间：2026-04-22 00:25:29_
