[根目录](../../../AGENTS.md) > [src](../../) > [server](../) > **wiki**

> 一旦本文件夹内的 Saga 事务契约、wikilink/frontmatter 规则、窄写内核或文件成员发生变化，请同步更新本文档。

# `src/server/wiki/` — Vault 事务核心（Saga）

## 模块职责

将页面内容与随附资产的变更以**可回滚 Saga 事务**落地到 `vault/`、SQLite 索引与 git 历史，并承载全应用唯一的 wikilink、frontmatter、slug/path 身份、保真护栏、编辑版本与灾难重建内核。

## 核心约束与边界

- **Saga 执行顺序与补偿边界**：`createChangeset(jobId, subject, entries)`（内含数学定界符归一）→ `validateChangeset` → `applyChangeset` 通过 `acquireVaultWriteLock` 持锁恢复遗留操作，再执行本次前置检查（`assertCanApply` / `expectedPreHead` / 主题维护态与 `mutationEpoch` / `assertBaseVersion`；前置检查失败直接抛错并在外层 `finally` 释放锁，**不进入回滚补偿**）→ 写 `operations.pending` + `preHead` → 进入写入区：写 fs → SQLite 事务（pages / wiki_links / pages_fts）→ `commitVaultChanges`（带 `[subject:<slug>]` 与 `[cs:<id>]` 标记）→ 标记 `applied` → 释放锁。进入写入区后任一步失败由 `applyChangeset` 内部自动调用 `rollbackChangeset` 补偿（恢复 Git 至 `preHead`、清理未跟踪文件并重索引本主题）并外层释放锁，调用方不得重复回滚。
- **采集提交与取消** 在同一 SQLite IMMEDIATE 事务中执行 `assertBaseVersion` 并登记带 `preHead` 的 pending 操作。采集提交前复核原文与元页，检查失败时没有写入，无须补偿。取消先提交时采集失去执行权，登记先提交时取消返回冲突，不能在 Git 提交途中标记为已取消。
- **崩溃恢复（roll-forward）**：Worker 启动时及运行中发现采集发布租约过期时，先取 vault 锁再由 `recovery.ts::recoverLockedOperation` 加载记录。`recoverPendingOperation` 在 `preHead..HEAD` 查找 `[cs:<id>]` 标记：找到则前滚（幂等 reindex、写 `postHead` 和 `applied`，有其他未决操作时等全部恢复完再刷新来源关联）。未找到且 `HEAD === preHead` 则回滚，采集仅撤销同一索引事务中实际插入的来源关联，只还原本次改写的文件，额外来源文件仅撤销暂存。旧版未留下补偿清单时，从任务 `webSnapshots` 及同主题来源确定新增和复用快照的原件与 JSON 路径，不还原或删除这些文件。`HEAD !== preHead` 时绝不 `restoreToHead`，仅标 `rolled-back` 并告警。
- **写入边界**：Subject ZIP 导入/删除、孤儿来源清理与 `/api/reset` 走各自受 `vault-mutex` 保护的生命周期流程；阅读进度、高亮与未并入解释卡片只写 DB。
- **单一真实源**：
  - `wikilinks.ts` 是 `[[Target]]` 与 `[[other-subject:Page|Alias]]` 解析及 `hasSameSubjectLinkTo` 的唯一实现，前端 `lib/markdown-client.ts` 只做子集镜像。
  - `frontmatter.ts` 是白名单实现（必填 `title/created/updated/tags/sources`，可选 `summary/aliases/pathSummary`），未声明键会在往返中丢弃。
  - `page-identity.ts` 是 `wiki/<subject>/<slug>.md`、`assertCanonicalPageSlug`、`deriveUniqueSlug` 与 `META_PAGE_SLUGS`（`index`/`log`）唯一源。
  - `rewrite-fidelity.ts` 集中定义 `supplement` / `merge-update` / `fix` 三档保真阈值。
- **Saga auxiliary 种类**：默认 `source-sidecar`（`.llm-wiki/sources/<subject>/*.json`）、`asset`（`assets/<subject>/…`）、`reading-path`（`.llm-wiki/reading-path/<subject>/order.json`）。

## 成员清单

### 事务、锁、恢复与重建

| 文件 | 职责 |
|------|------|
| `wiki-transaction.ts` | Saga 主控：`createChangeset`（含数学定界符归一，保留 YAML / YML 页头、语法树确认的代码范围、合规围栏及原有行尾，跨行公式重铺后开闭栏独占一行）、`validateChangeset`、`applyChangeset`、`rollbackChangeset`。建立索引的 SQLite 事务在读主题前用 `IMMEDIATE` 取得写锁，防止并发入队造成快照失效。文件写入和 Git 提交仍在该事务外。采集将新增关联和受影响来源按 operation 存入 `publication-links`，提交及恢复都按当前有效的完整关联刷新来源文件。补写失败保留清单，启动或下次普通写入时复用最新索引补写。页面成功提交后按需入队补空描述，入队失败不回滚 |
| `wiki-store.ts` | 纯文件系统读写：`readPageInSubject`、`readPageRawInSubject`、`readVaultAsset`、`writeVaultFiles`、`deleteVaultFile`、`scanWikiPages` |
| `committed-pages.ts` | `readCommittedPage` 在独立页读取前后比较版本，遇到未决或重叠的发布时改用 `withCommittedPages` 持锁重读。跨页扫描持短锁，锁内不调用模型 |
| `vault-mutex.ts` | 普通写者用 `acquireVaultWriteLock` 在读 HEAD 之前先恢复遗留操作。底层 `acquireVaultLock` 提供进程内互斥队列 + 跨进程 `.vault.lock`（O_EXCL + 30s mtime 心跳 + 双条件 stale 判定） |
| `recovery.ts` | 启动和运行中共用的持锁恢复入口，Git 提交标记查询失败保留待恢复状态并中止本轮写入。Pending operation 三分支崩溃恢复（`rolled-forward` / `rolled-back` / `orphaned`）。采集回滚无法清理文件或重建相关索引时，保留 `pending` 和补偿清单供下一写者重试。无清单的旧版采集只撤销本任务与已回滚新页的关联，保留原有页面的关联 |
| `maintenance-files.ts` | 删除/重置等维护流程的暂存备份与中断恢复。单次采集清理通过 `deletedJobId` 复查任务行决定是否恢复，不修改主题代次（`stageVaultPaths` / `recoverInterruptedVaultMaintenance`） |
| `indexer.ts` | `indexTouchedPages` / `rebuildPageIndex` / `rebuildSearchIndex`（写 pages、wiki_links、FTS5 并联动阅读进度版本与删页清理）。`matchesIndexedPageContent` 为旧采集断点兼容全量原文哈希和增量的元数据加正文哈希 |
| `rebuild.ts` | `rebuildDatabaseFromVault`：从 vault 全量重建 SQLite 内容索引与来源侧车关联。URL 的预览、余文和分块保留在侧车，SQLite 仅恢复展示字段等元数据。未决操作、已发布但还未收尾的采集和未写回的来源关联均阻止清空索引 |

### 文档格式、链接与身份

| 文件 | 职责 |
|------|------|
| `frontmatter.ts` | gray-matter 白名单解析/序列化/校验（失败时复用 `lib/frontmatter-colons.ts`） |
| `markdown-visibility.ts` | 核查、分块和图片保护共用 `markdownVisibility`。`markdownLabelEnd` 按原稿确定链接和图片的可见文字范围。保留 Markdown 原始节点与偏移，标出超过 GFM 表头的单元格和正文无法到达的脚注。按首条定义处理直接、间接与循环引用，供图片解析的链接定义仍覆盖全文 |
| `markdown.ts` | `parseWikiDocument` / `serializeWikiDocument` 组合 frontmatter 与 wikilinks |
| `wikilinks.ts` | 全应用 wikilink 解析、规范化与 `hasSameSubjectLinkTo` 单一真实源。`wikiLinkLabelRange` 按已解析的标题、锚点和别名给出显示文字范围，供采集核查映射回原稿 |
| `title-resolver.ts` | `buildTitleResolver` / `projectedPageDirectory`：按目标主题隔离并支持同批投影的标题查找 |
| `page-identity.ts` | path ↔ `(subject, slug)` 互转、`assertCanonicalPageSlug`、`fitsPageFileNames`（逐段检查 UTF-8 字节数，末段计入 `.md`）、`deriveUniqueSlug`、`META_PAGE_SLUGS` |
| `locate-page.ts` | `/wiki/<slug>` 页面定位组合逻辑（当前主题 → alias → 唯一跨主题回退 → elsewhere → 404） |
| `page-subject-fallback.ts` | 无显式 `?s=` 且恰有唯一其他主题命中时的纯回退判定 |
| `meta-pages.ts` | `index.md` / `log.md` 确定性渲染（按学习路线排序、零 LLM）与改名换标题 `retitleMetaPage` |
| `markdown-block-anchor.ts` | 选区块级锚点构造与原始正文指纹校验（`createMarkdownBlockAnchor`） |
| `editor-version.ts` | 整文件编辑快照、SHA-256 版本标识与锁内版本断言（`readEditorSnapshot` / `assertEditorVersions`） |
| `search-preview.ts` | 搜索列表摘要（`searchPreview`）与按需首段短摘录（`searchExcerpt`） |

### 写入规划、窄写、护栏与历史

| 文件 | 职责 |
|------|------|
| `page-operation-plan.ts` | `create/update/patch/delete/metadata/link/move/tag-batch` 共享 plan/apply 与 `expectedPreHead` 校验 |
| `page-ops.ts` | Direct 页面写入内核（含 merge/split 及资产附带，无 emit/enqueue） |
| `narrow-write.ts` | `metadata-patch` 与 `link-ensure` 纯内核（含 `link` 模式 40 字与跨句/方括号锚点约束） |
| `relink.ts` | 改标题、合并/拆分与页面 move 的 token 级反向链接重写纯函数 |
| `split-plan.ts` | 拆分页唯一 slug 派生与恰一 `isPrimary` 规划纯函数 |
| `curate-plan.ts` | Curate scope 邻居扩展与 `createCurateGuard`（caps/seed/allowedSet/保护页） |
| `page-identity-migration.ts` | 页面 move 时幂等迁移 `page_sources` / embedding / evidence / reading-progress / explain-cards / highlights |
| `unified-diff.ts` | 审批预览 unified diff 生成 |
| `history.ts` | `buildHistoryEntries` 合成版本时间线（API 与 `history.list` 共用） |
| `revert.ts` | `buildRevertEntries` 构造逆向 changeset（保留 `auxiliary` 资产与页面还原） |
| `rewrite-fidelity.ts` | 统一保真护栏（长度、wikilink、heading、frontmatter，三档 `FIDELITY_PROFILES`） |
| `quiz-separator.ts` | `[!quiz]` 答案分隔符确定性判定与行级修复（`findQuizSeparatorViolations` / `repairQuizSeparator`） |
| `bare-callout.ts` | 裸 callout 缺 `> ` 标记的确定性判定与保守修复（`findBareCalloutViolations` / `repairBareCallouts`） |
| `asset-image-lines.ts` | `findAssetImageBlocks` / `restoreAssetImageLines` 共用阅读页解析器识别图片、引用定义和段落独立残行。按公式归一后的实际结构计数。公式内外有同址残行时只修正文，写入后无法复现修复结果时增量跳过、增强和核查回到底稿。同行的行内 HTML 不遮蔽真实图片。同址图片先按原行、图注与所在段落或表格匹配已保留的图，再按题外、题干和答案区分别为裸路径预留各自可分配的缺口，按明确图注分配剩余图片。引用式原图可还原为行内图片。按段落节点区分列表内的缩进正文与代码，首行按首个子节点定位，保留列表标记和任务勾选框。同址图注更新先按题干和首个分隔符两侧配对，缺右括号的残行优先匹配明确图注。整图插入顶层时清除原列表的缩进并重新解析验证数量。原题无法唯一匹配时增强和核查保留底稿，增量跳过。两种模式原位替换均保留新稿的引用前缀、缩进和行尾。增量写作用 `repair-only`，图注可确定才原位替换独立残行，不改变行数。增强和核查还会补回被删除的图片块，按定位行所属的顶层 Markdown 节点末尾插入，不能拆开题框、表格或列表。内嵌图只补图片本身，避免复制旧正文或表格行。含图标题可定位其后的图片，丢失时不随下一张图再次插入。整块补图后逐一核对所有本地图片地址和准确数量。按地址和显示文字保护原有链接，比较时忽略行内 HTML 节点，代码中的字面标签照常保留。表格仅统计表头列数以内的图片。脚注图片和残行仅扫描从正文直接或间接引用到的首份定义，遇到循环只扫描一次，链接与图片的引用定义仍按全篇解析。页头、表格、代码示例中的地址不作为残行 |
| `figure-slot.ts` | `figure` 围栏图位的解析、替换与失败降级文字说明。有独立说明时省略图片专用图注，缺说明时兼容旧图注。旧格式仅供核对历史断点（`parseFigureSlots` / `degradeAllFigureSlots`） |
| `figure-trim.ts` | 白底示意图裁留白并缩至 640px 长边（`fitDiagramForStorage` / `findFigureCrop` / `isWhiteBackgroundFigure`） |
