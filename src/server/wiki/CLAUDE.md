[根目录](../../../CLAUDE.md) > [src](../../) > [server](../) > **wiki**

# `src/server/wiki/` — Vault 事务核心（Saga）

## 模块职责

把"LLM 产生的计划"落地为**可回滚**的 vault 变更，同时保持 SQLite 索引与 git 历史一致。是页面内容和随附资产的写入内核。Subject ZIP 导入/删除、来源文件清理和 reset 是独立生命周期流程，使用共享 vault 锁及各自补偿；阅读记录、高亮与未并入解释卡片只写 DB。

## 入口与启动

没有单独进程入口；被 `services/*` 和同步页面 Route Handler 调用。典型顺序：

```
createChangeset(jobId, subject, entries)        ← 必须传 Subject（id+slug）
       │
       ▼
validateChangeset(changeset)                    ← subject-scoped knownSlugs/titleMap
       │                                           跨主题 [[s:p]] 单独校验对方 subject
       ▼
acquireVaultLock → getVaultHead → 校验主题状态与 epoch → assertBaseVersion（可选，仅一次）
       │
       ▼
写入 operations.pending 与 preHead
       │
       ▼
writeVaultFiles / deleteVaultFile               ← 文件系统：vault/wiki/<subject>/...
       │
       ▼
db.transaction:
  pagesRepo.upsert/delete (传 subjectId)
  wikiLinks 重建（含 target_subject_id）
  pages_fts 同步
       │
       ▼
commitVaultChanges(jobId, "[subject:<slug>] ... [cs:<changesetId>]")
       │
       ▼
operations.status = 'applied'                   ← 释放 lock
```

失败任何一步：`rollbackChangeset(changeset)` 会 `restoreToHead(preHead)` 强制回滚 git，并清掉 SQLite 中对应变更，**仅** reindex 本 subject。

**崩溃恢复（roll-forward）**：git commit 与 `operations.status='applied'` 落库之间不是原子的——进程若恰好在两步之间崩溃，operation 会停在 `pending`，但变更其实已经提交成功。commit message 末尾的 `[cs:<changesetId>]` 标记就是给这种情况用的：worker 启动时（`worker-entry.ts`）对每条 pending operation 调用 `recovery.ts::recoverPendingOperation(changeset)`，在 `preHead..HEAD` 提交范围内查找标记（`git-service::findCommitWithMarker`；并发调度下本 changeset 的提交可能已被后续提交盖过，不能只看 HEAD）三分支判定——① 范围内找到标记提交→**前滚**（postHead=**该提交**哈希 + `applied` + 幂等 `indexTouchedPages`，不碰 git）；② 没找到且 HEAD===preHead→常规 `rollbackChangeset`；③ 没找到且 HEAD!==preHead（本 commit 未落地但之后已有别的提交）→**不做** `restoreToHead`（会连累后续提交），只标 `rolled-back` 终态并记录告警，交人工核查。

## 对外接口

| 文件 | 导出 | 用途 |
|------|------|------|
| `markdown-block-anchor.ts` | `createMarkdownBlockAnchor` | 选区若提供原文指纹，必须与实际用于构造锚点的整篇正文匹配。 |
| `editor-version.ts` | `readEditorSnapshot / editorVersion / assertEditorVersions` | SHA-256 绑定主题 ID、规范 slug 与完整原文件，包含 YAML 注释。另附可重定向的旧地址供发现草稿。编辑基准独立于阅读正文指纹和全库 HEAD |
| `wiki-transaction.ts` | `createChangeset(jobId, subject, entries) / normalizeWikiMarkdownEntries / validateChangeset / applyChangeset / rollbackChangeset` | Saga 状态机主控；`Changeset` 含 `subjectId/subjectSlug`；`createChangeset` 顺带把页面正文的数学定界符归一成 canonical 形态（见变更记录 2026-09-15）|
| `wiki-store.ts` | `readPageInSubject(subjectSlug, slug) / readPageBySlug(legacySlug, titleResolver?) / readRawSource / readVaultAsset / writeVaultFiles / deleteVaultFile / scanWikiPages(subjectSlug?)` | 纯文件系统封装；vault/wiki/<subject>/ 与 vault/assets/<subject>/ |
| `markdown.ts` | `parseWikiDocument / serializeWikiDocument`、类型 `WikiDocument` | 组合 frontmatter + wikilinks，透传 currentSubjectSlug |
| `frontmatter.ts` | `parseFrontmatter / serializeFrontmatter / validateFrontmatter`、类型 `WikiFrontmatter` | gray-matter 封装，解析失败时复用 `lib/frontmatter-colons.ts` |
| `search-preview.ts` | `searchPreview` / `searchExcerpt` | 搜索列表按原规则准备摘要和命中片段。选中项按需取首个可读 Markdown 段落及上方标题，分别限制 360 和 120 字，跳过纯图片、围栏代码、公式块和重复摘要 |
| `title-resolver.ts` | `buildTitleResolver / projectedPageDirectory` | 供索引与写入校验共用。校验时先用改动后的文件头替换同批页面的标题和旧地址，删除项不作为目标。按目标主题缓存标题映射，先查原文和不区分大小写的标题，未命中由 `extractWikiLinks` 归一 slug。 |
| `wikilinks.ts` | `pageTitleMap / pageAliasSlugs / extractWikiLinks(md, { currentSubjectSlug, titleResolver }) / resolveWikiLinkTarget / normalizeWikiLink / hasSameSubjectLinkTo(content, targetSlug, subjectSlug, resolveTitle?)`、类型 `ExtractedLink`（含 `targetSubjectSlug` / `rawTitle`） / `TitleResolver` | **全应用 wikilink 单一真实源** + `[[subject:page]]` 跨主题语法。`hasSameSubjectLinkTo` 是 **missing-crossref 判据的单一真实源**：lint discovery（`services/lint-semantic-validation`）与 Fix 写后复检（`services/fix-crossref-postcondition`）共用它，两边各写一份必然漂移成「发现时说缺链接、复检时说不缺」的相反结论 |
| `page-identity.ts` | `parseWikiPath(path) → { subjectSlug, slug } / buildWikiPath(subjectSlug, slug) / slugFromTitle / assertCanonicalPageSlug / deriveUniqueSlug(title, existingSlugs) / GENERAL_SUBJECT_SLUG / META_PAGE_SLUGS` | path ↔ (subject, slug) 互转；任何路径拼接/读取前用 `assertCanonicalPageSlug` 拒绝 `..`、绝对路径与未规范化 slug；`deriveUniqueSlug` 为 create/split 共用的唯一 slug 派生（冲突自动加后缀）；`META_PAGE_SLUGS`=内置系统页（index/log）单一源 |
| `rewrite-fidelity.ts` 🆕 | `checkRewriteFidelity(original, revised, profile) / FIDELITY_PROFILES`（三档：`supplement`/`merge-update`/`fix`；`reshape` 档随 reshape 退役删除） | **统一保真护栏单一真实源**（T1.4）：长度/wikilink（复用 `wikilinks.ts::extractWikiLinks`，preserve/subset/none）/heading/frontmatter 四项检查，阈值集中在 `FIDELITY_PROFILES`；fix/supplement 既有护栏 + ingest merge-update 共用同一实现，不再各写一份 |
| `quiz-separator.ts` 🆕 | `findQuizSeparatorViolations(markdown) / repairQuizSeparator(markdown)` | `[!quiz]` 答案分隔符的确定性判定与修复（**摄入侧**兜底，渲染侧刻意保持纯结构判定）。判定镜像 `markdown-client.ts` 的 remark 插件集，只在 mdast 缺 `thematicBreak` **且**块内有 `---` 字面量（被吃成 setext 标题）或答案标签行时才判违规——**只有问题、没有答案的形态不算违规**（存量 204 处是既有兼容设计）。修复在原始文本行上插入 `>` / `> ---`，正文其余部分逐字节保留、幂等；无歧义标签（`答案`/`参考答案`/`Answer`）优先于歧义标签（`答`/`A`，可能只是选择题选项 A）。由 `agents/runtime/quiz-separator-guard.ts`、`agents/runtime/commit-pending.ts` 与 `scripts/repair-quiz-separator.ts` 三处共用 |
| `figure-slot.ts` 🆕 | `parseFigureSlots / renderFigureImage / renderFigureFallback / replaceFigureSlots / degradeAllFigureSlots / countRasterImages` | 图位（`figure` 围栏块：`caption`/`fallback`/`why`/`style`/`aspect` + `---` 后的逐项规格）的确定性解析与替换，只认顶层围栏、按 offset 替换、其余正文逐字节不变；失败优先显示读者说明，旧格式保留图注。由 enrich 阶段的填图与 `commit-pending` 的兜底共用。spec 见 `docs/specs/2026-12-01-figure-slots.md` |
| `figure-trim.ts` 🆕 | `fitDiagramForStorage(bytes) / findFigureCrop(bytes) / isWhiteBackgroundFigure(bytes)` | 示意图入库整形 `fitDiagramForStorage`：裁留白后把长边缩到 `FIGURE_DIAGRAM_MAX_EDGE`=640（不放大），配合阅读页资产图的 `2x` 声明显示成约 320 宽；入库转码与修复脚本共用。`isWhiteBackgroundFigure` 供修复脚本把满幅插画挡在外面（文件里没存风格）。裁留白 `findFigureCrop`：按内容外接框外扩一圈边距（内容长边的 3%，按内容算以保证幂等）裁掉固定画布四周的白边；只裁白底图（四个角都接近白色），省不到 5% 不裁，任何失败按不裁处理。spec 见 `docs/specs/2026-12-02-figure-trim-whitespace.md` |
| `indexer.ts` | `indexTouchedPages(subjectId, slugs) / rebuildPageIndex / rebuildSearchIndex` | 全量重建按页面身份优先使用规范目录，扁平同名文件保留在磁盘但不参与索引。只有旧副本且已有该页阅读记录时要求先核对迁移。把解析结果写入 pages + wiki_links + FTS，更新现有阅读记录的正文版本。Saga 真实删除时传 `deferReadingDeletes`，提交后才清理阅读记录 |
| `locate-page.ts` 🆕 | `locatePage({ slug, activeSubject, explicitSubject }, deps) → PageLocation`（`page` / `alias` / `elsewhere` / `missing`）、类型 `LocatePageDeps` / `ElsewhereHint` | `/wiki/<slug>` 的定位组合逻辑，repo 以依赖注入便于内存测试；顺序：当前 subject 命中 → alias 重定向 → 跨 subject 唯一命中回退（`?s=` 未显式生效时）→ 多命中提示页 → 404。`generateMetadata` 与页面共用 |
| `page-subject-fallback.ts` 🆕 | `resolvePageSubjectFallback({ explicitSubject, candidateSubjectIds })` | 纯判定：`?s=` 未显式生效且恰有一个其他 subject 拥有该 slug → 回退到它；多命中（`index`/`log`）与显式 `?s=` 一律 null。语义：`/wiki/foo` 从「当前 subject 的 foo」变为「当前 subject 优先，否则唯一的 foo」——cookie 只反映最后一次切换，历史里无 `?s=` 的 URL 切换后都会失效 |
| `meta-pages.ts` 🆕 | `renderIndexPage(pages, opts) / renderLogPage(entries, opts) / parseLogEntries(existingLogMd) / buildIngestLogEntry(sources, pageCount) / resolveTemplateLang(wikiLanguage)` | **T2.1**：subject 系统元页（`index.md`/`log.md`）确定性渲染，取代原 `ingest-indexer` LLM 结构化输出——纯函数，零 LLM 调用。index 按 `opts.order`（主题学习路线清单，经 `reading-path/sort.ts::sortByReadingPath`）渲染扁平列表，不分组、不编号，不在清单的页按标题追加末尾（2026-09-28 起；此前按首个 tag 分组），条目 `[[slug\|Title]] — summary`；intro 识别新旧两版模板（旧版「分组索引」改名时沿用旧文案）；log 保留最近 `MAX_LOG_ENTRIES=50` 条（新条目在前），既有条目由 `parseLogEntries` 解析既有正文 bullet 行还原。`resolveTemplateLang` 把自由文本 `wikiLanguage` 粗略二值化为 zh/en 模板（只影响分组标题/表头等固定文案，不影响页面 title/summary 本身的语言）。调用方 `ingest-service.ts::finalizeIngest`。`retitleMetaPage(kind, md, subjectName, now)` 供 project 改名：按模板后缀/intro 位置定点换名（保持原模板语言、其余正文逐字节不动），无改动返回 null；调用方 `services/subject-meta-sync.ts` |
| `relink.ts` | `rewriteBacklinkText / repointLinksToPage / rewriteLinksForPageMove` | 纯函数：标题变更、合并/拆分与页面 move 共用 token 级重写，保留 subject 前缀、锚点和显示别名；move 只改当前 Subject 源文件 |
| `split-plan.ts` | `planSplitPages(pages, existingSlugs, sourceSlug)` | 纯函数：把 LLM 拆分页清单整理为可落盘页——`deriveUniqueSlug` 派生唯一 slug（冲突加后缀、排除 sourceSlug）+ 保证恰一 `isPrimary`（④c） |
| `narrow-write.ts` | `normalizeMetadataPatch / prepareMetadataPatch / buildLinkEnsureEdit` | metadata/link 窄写纯内核：字段规范化、alias 身份冲突、唯一自然锚点、Markdown token 边界、link/unlink/retarget 与跨主题 target 形态校验；零 I/O、零 LLM。**`link` 模式的锚点形态**：`MAX_LINK_ANCHOR_LENGTH=40` + 不得含句末标点/换行 + 不得含 `[` `]` `\|`——`displayText` 不传时锚点默认是整个 `oldString`，不设限就会把整段 prose 包成链接文本；方括号那条是正确性（提取侧 `[^\[\]]+?` 不认，写进去也不成链）。三条**只管 `link`**：`unlink`/`retarget` 的 displayText 必须与既有链接逐字相等，设限等于把已写成长锚点的页面锁死、连解链都做不了。违规一律抛错让模型带信息重试，不自动收窄（截断会切出半截词，选哪个词是语义判断）。见 `docs/specs/2026-09-12-link-ensure-anchor-constraints.md` |
| `page-ops.ts` | `executePageMerge/Split/Delete/Create/Update/Patch/MetadataPatch/LinkEnsure` + `applyPatchEdits` | 所有页面写入的 direct 执行内核（Saga）；无 emit / 无 embed enqueue，由调用方持有调度。metadata patch 逐字复用正文并把 title relink 放入同一 changeset；link ensure 只把确定性单 edit 委托 patch plan，唯一写对象是 source page |
| `page-operation-plan.ts` / `unified-diff.ts` | `planPageCreate/Update/Patch/Delete/MetadataPatch/LinkEnsure/Move/TagBatch` + `applyPlannedPageOperation` | direct 与审批共享的 plan/apply 层；TagBatch 从 Vault frontmatter 读取标签事实，保护 meta 页并把全部页面更新纳入一个 changeset；move 规划 old delete + new create + backlink/source sidecar 更新；`expectedPreHead` 在 vault mutex 内、任何 fs/DB 写入前核对，避免批准陈旧预览覆盖并发提交 |
| `page-identity-migration.ts` | `collectPageIdentityMoves / migratePageIdentityCaches` | 按 changeset move marker 幂等迁移 page_sources、embedding、page_evidence、page_reading_progress、explain-card 与 highlight slug，供 apply/rollback/recovery/History revert 共用 |
| `curate-plan.ts` | `expandScopeWithNeighbors(seedSlugs, links, subjectId, metaSlugs)` / `createCurateGuard(opts: { seedSet, allowedSet, caps })` | 纯函数：scope 扩展（含邻居）；Guard 强制 allowedSet/seed/meta 边界，并分别限制 merge/split/delete/create/update；metadata/link 窄写共用 `canEditPage` 与独立 update cap |
| `revert.ts` | `buildRevertEntries(entries, fileAtPreHead, currentExists)` | 纯函数：给定原 Changeset entries + git preHead 文件快照 + 当前页面存在状态，构造 inverse changeset 条目（preHead 无→delete / 有+当前存在→update 旧内容 / 有+当前不存在→create 旧内容），供 History API 与 `services/history-tools.ts` 共用（⑥ / Phase 3B） |
| `history.ts` | `buildHistoryEntries(rows, commitBySha)` | 纯函数：合成 HistoryEntry[]（类型推断：jobType 优先否则全 delete→delete/否则 edit、受影响页列表、git 时间戳），供 History API 与 `history.list` 共用（⑥ / Phase 3B） |
| `rebuild.ts` | `rebuildDatabaseFromVault` | 重建页面、链接、FTS 与来源关联。有进度的主题必须能找到原目录。未完成的维护和操作须先恢复。显式重建用同一 IMMEDIATE 事务重建索引、恢复来源和清理缺页阅读记录。页面、链接及仅索引正文的 FTS 共用一次扫描，清理前逐个复核缺失页，文件仍在即回滚。单个来源 sidecar 的容错读取沿用原规则。阅读进度、正文基准、高亮、未并入解释卡片、会话、设置和证据等独立 DB 数据不能从 vault 恢复 |
| `vault-mutex.ts` | `acquireVaultLock(tuning?)` | 进程内互斥队列 + **跨进程文件锁**（vault 同级 `.vault.lock`，O_EXCL 原子创建）；持锁期间 30s 心跳刷新锁文件 mtime（`unref()` 定时器，release 时 try/finally 清理），stale 判定收紧为双条件——mtime 距今 > 3×心跳间隔 **且**（持锁进程不存活 **或** mtime 距今 > 硬上限 30min），避免长任务（>10min）被误判悬挂夺锁；写路径分散在 Next.js 与 worker 两进程，仅内存锁不够。`tuning` 参数仅供测试注入更短的常量 |
| `recovery.ts` | `recoverPendingOperation(changeset): Promise<'rolled-forward' \| 'rolled-back' \| 'orphaned'>` | 崩溃恢复三分支判定（见上文"崩溃恢复"）；被 `worker-entry.ts` 启动时对每条 pending operation 调用，取代旧的"pending 一律回滚" |

### 解释卡片与资产并入

`services/explain-card-service.ts::mergeExplainCardIntoPage` 重定位原文块锚点，把卡片中仍被引用的例图转为 `assets/<subject>/card-<id>.<ext>`，与页面 update 放入同一 changeset。`page-operation-plan.ts` / `page-ops.ts` 支持 update 附带资产；History inverse entries 保留 `auxiliary` 种类，含资产的操作也能回滚。Saga 成功后才按所写版本删除 DB 卡片及其暂存例图。并入失败或卡片已更新时保留卡片。历史回滚恢复页面/资产，不重建已删除的暂存卡片。

## 数据契约（`WikiFrontmatter`）

必须字段：`title / created / updated / tags / sources`。
校验失败的 page 不能通过 `validateChangeset`。

可选字段：`summary / aliases / pathSummary`。`parseFrontmatter` / `serializeFrontmatter` 是**白名单**实现，未在这里声明的键经一次 parse → serialize 就会被静默丢弃；`pathSummary`（2026-09-28）是学习路线的排序摘要，只供排序、不渲染。

Saga auxiliary entry 的三种 kind：`source-sidecar`（缺省，`.llm-wiki/sources/<subject>/*.json`）、`asset`（`assets/<subject>/…`）、`reading-path`（精确路径 `.llm-wiki/reading-path/<subject>/order.json`，JSON 校验）。未声明 kind 的 auxiliary 一律按 source sidecar 判，不能借道写别的路径。

## Wikilink 语法（唯一真实源）

| 语法 | 含义 |
|------|------|
| `[[Target]]` | 本 subject 内的页（按 title 解析回 slug） |
| `[[target-slug]]` | 本 subject 内的页（直接 slug） |
| `[[Target#Heading]]` | 本 subject 内带 anchor |
| `[[Target\|Alias]]` | 本 subject + 渲染别名 |
| `[[other-subject:Page]]` | 跨主题：明确目标 subject + 该 subject 内的 title 或 slug |
| `[[other-subject:page-slug\|Alias]]` | 跨主题 + 别名 |

> 解析顺序：`splitFirst(rawInner, ':')` → 若前缀符合 slug 正则 `^[a-z0-9][a-z0-9-]*$` 视为 subject 前缀；否则按本 subject 解析。`extractWikiLinks` 兼容旧 `(md, resolver)` 与新 `(md, options)` 双签名；resolver 接收 `(rawTitle, targetSubjectSlug?)`，必须按目标 Subject 隔离同名 title。

## 关键依赖与配置

- `gray-matter` —— YAML frontmatter parsing。
- `simple-git` 通过 `git/git-service.ts` 调用。建库与全量暂存前检查 vault 和现有 Codex 专用凭据目录是否重叠。
- `unified` / `remark` —— `wikilinks.ts` / `markdown-client.ts` 使用，用于链接定位。

## 扩展指南

- **新增 frontmatter 字段**：
  1. 更新 `frontmatter.ts` 的 `WikiFrontmatter` 接口与 `validateFrontmatter`；
  2. 同步 `src/lib/contracts.ts::WikiPage`（如需持久化）；
  3. 更新 `indexer.ts::indexTouchedPages` 写入新列。
- **新增 wikilink 语法**：必须**只改** `wikilinks.ts`，并在 `src/lib/markdown-client.ts` 镜像渲染规则；不要在前端业务组件 / lint / LLM 校验复刻。
- **Saga 变更**：任何修改都要保证幂等 —— `rollbackChangeset` 可以被安全地调用多次。

## 测试与质量

已覆盖（`__tests__/`，vitest；数量以本轮运行报告为准）：wikilink 解析与跨主题解析、Subject-aware title resolver（大小写 canonical slug、跨 Subject 同名隔离）、Saga validate/apply/rollback/recovery、frontmatter round-trip（emoji / fenced code / Windows CRLF）、relink/split/meta pages、page identity 与 canonical slug、create/update/patch/delete/move、统一 diff/陈旧 HEAD、Curate Guard、metadata/link 纯窄写与 plan/apply。move 集成测试覆盖 alias/旧 URL 解析、当前与跨 Subject 链接、source sidecar、全部 slug 派生缓存及反向回滚。

## 常见问题 (FAQ)

- **SQLite 事务成功但 git commit 失败？**
  Saga 顺序是"先文件 → 先 DB → 最后 git"。git commit 失败触发 rollback：
  - `restoreToHead(preHead)` 强制回滚工作目录；
  - DB 事务已提交 → 需要用 `operations.changeset_json` 反向应用。
  这一路径由 `rollbackChangeset` 负责。
- **为什么读页面要同时支持 titleResolver？**
  为了把 `[[Title With Spaces]]` 这类别名解析到实际 slug —— 这是 `wikilinks.ts` 的职责。

### 编辑写入与并发

整文件 PUT 的版本断言通过 `applyChangeset` 的 `assertBaseVersion` 传入。在 vault 锁内、主题维护校验后、创建 pending 操作前执行，拒绝时没有待回滚的文件或操作。不可用 `assertCanApply` 做整文件版本核验，因为后者还会在写后复查。标题联动只为实际会改写的同主题引用文件记录原始基准。提交回执取 `changeset.entries[0]` 归一后的文本，避免释放锁后把别人的新提交误认成本次结果。

## 相关文件清单

```
src/server/wiki/
├── editor-version.ts    # 整文件编辑版本与关联文件核验
├── wiki-transaction.ts   # Saga 主控
├── wiki-store.ts         # fs 读写
├── vault-mutex.ts        # 进程内队列 + 跨进程文件锁
├── markdown.ts           # WikiDocument 组合
├── frontmatter.ts        # gray-matter 封装
├── title-resolver.ts     # 索引与写入校验共用的主题级标题查找
├── wikilinks.ts          # ★ 单一真实源
├── page-identity.ts      # slug ↔ path
├── rewrite-fidelity.ts   # 🆕 统一保真护栏（三档 profile，T1.4）
├── quiz-separator.ts     # 🆕 quiz 答案分隔符判定 + 确定性修复（纯函数）
├── indexer.ts            # 写入 pages + FTS
├── relink.ts             # 改标题/重指引用 重写（纯函数）
├── split-plan.ts         # 拆分页 slug 派生 + 恰一主页（纯函数）
├── narrow-write.ts       # metadata/link 窄写纯函数与确定性 edit
├── page-operation-plan.ts # create/update/patch/delete/metadata/link/move 共用 plan/apply
├── page-identity-migration.ts # move 派生缓存正反向迁移
├── unified-diff.ts       # 审批预览统一 diff
├── page-ops.ts           # 页面写入 direct 内核（无 emit/enqueue）
├── curate-plan.ts        # scope + Guard（caps/seed/allowedSet/update/保护页）
├── revert.ts             # 还原 changeset 条目派生（纯函数，⑥）
├── history.ts            # 合成 HistoryEntry 时间线（纯函数，⑥）
└── rebuild.ts            # vault → DB 全量重建
```

### 无图时的说明

图位的 `fallback` 是可独立阅读的一行说明。填图失败、超额或提交兜底均使用此说明，不把绘图规格或原因展示给读者。旧格式缺说明时保留图注，图注和说明均缺失时省去空块。未闭合围栏仍按普通文本保护，避免丢失后面的正文。

## 变更记录 (Changelog)

| 日期 | 变更 |
|------|------|
| 2026-12-17 | 写入前按同批页面计算可用标题与旧地址。目录与索引共用标题映射规则。 |
| 2026-12-17 | 索引与 changeset 校验共用 buildTitleResolver，先查原始标题，未命中才由 extractWikiLinks 归一为 slug。 |
| 2026-12-17 | 解释卡合入流程沿用正文与图片同一 Saga，卡片清理仅针对已写入的快照。 |
| 2026-12-17 | 沿用文件头修复函数导出，纯函数移到 lib 供预览使用。 |
| 2026-12-17 | 创建选区锚点时校验精确正文版本，防止等长替换造成错位。 |
| 2026-12-17 | 读取编辑快照时补充仍有效的旧路径。保留写入前的规范路径版本断言。 |
| 2026-12-17 | 已有阅读记录但只剩同名扁平副本时回滚索引并提示检查迁移。 |
| 2026-12-17 | 同一页面的旧扁平文件和规范文件同时存在时，按规范文件重建索引、链接和阅读版本。 |
| 2026-12-17 | 显式重建共用一次文件扫描，进度清理前复核原文件是否真的缺失。 |
| 2026-12-17 | 显式重建前后检查阅读记录对应目录，遇未完成维护或扫描失败时回滚本轮索引及阅读数据的变化。 |
| 2026-12-17 | P5 增加按文件的编辑基准和 Saga 写前断言，保留已有整库 HEAD 保护和多点取消检查。 |
| 2026-12-17 | P4 增加只读搜索正文短摘录，不改变文章和检索排名。 |
| 2026-12-17 | 索引更新阅读版本，移动和逆向补偿迁移进度。真实删除在 git 提交后与 applied 标记同事务清理，回滚保留阅读记录。 |
| 2026-12-16 | 命令面板摘要去除文件头、公式和标记，沿用双链解析规则。 |
| 2026-12-15 | 图位文字与绘图规格分离。成功图片的图注与 alt 不变。 |
| 2026-12-12 | 初始化和全量暂存前禁止把专用授权目录纳入 vault。未使用专用身份的旧部署可继续使用父目录。 |
| 2026-12-02 | `figure-trim.ts` 新增 `fitDiagramForStorage`（裁留白 + 长边缩到 640），入库与修复脚本改用它 |
| 2026-12-02 | 新增 `figure-trim.ts`：位图裁留白的纯函数，入库与存量修复脚本共用。spec 见 `docs/specs/2026-12-02-figure-trim-whitespace.md` |
| 2026-09-28 | 学习路线：`frontmatter.ts` 白名单加 `pathSummary`；`wiki-transaction.ts` auxiliary 新增 `reading-path` kind（精确到当前 Subject 的 `order.json`）；`meta-pages.ts::renderIndexPage` 改为按 `opts.order` 渲染扁平列表（去 tag 分组），`INTRO_PATTERNS` 换成可识别新旧两版的 `INTRO_TEMPLATES`。纯函数核心在新目录 `src/server/reading-path/`（`capacity` / `order` / `sort` / `store`）。spec 见 `docs/specs/2026-09-28-reading-path.md` |
| 2026-09-23 | `meta-pages.ts` 新增 `retitleMetaPage`：project 改名时给 index/log 元页面换名，判据是模板结构（title 后缀 zh/en、index 标题下首个非空行匹配 intro 模板）而非旧名，已漂移的存量也能纠正；不符合模板的部分原样跳过。spec 见 `docs/specs/2026-09-23-subject-rename-meta-titles.md` |
| 2026-09-16 | `wiki-transaction.ts::normalizeWikiMarkdownEntries` 改用 `normalizeMathDelimitersWithStats`，warn 日志带 `describeMathStats` 分计（`replaced N, reflowed M, skipped K`）——归一函数同日新增跨行 `$$` 围栏重铺，两种模型抖动混在一条日志里各自的 prompt 加固效果就无从观察。`wiki-store.ts` 新增 `readPageRawInSubject(subjectSlug, slug)`：逐字节读页面原文，供 Fix 的 malformed-math pre-pass 原样送 Saga；走 `readPageInSubject` 再序列化会经一次 frontmatter 往返，diff 里混进与修复无关的键序 / 引号噪声。spec 见 `docs/specs/2026-09-16-math-fence-reflow-and-lint.md` |
| 2026-09-15 | 新增 `bare-callout.ts`（`findBareCalloutViolations` / `repairBareCallouts`）。动机：`vector-spaces.md` 的 16 个 callout 全部缺 `> ` 引用标记，渲染侧 `visitCallouts` 只给 blockquote 打 `data-callout`，于是 `[!pitfall]` 一类整条以字面文本露出；连带 quiz 不切分——**答案不折叠直接剧透、无判分按钮、该页永不产出掌握度证据**。从第一次提交起就是裸的（同一个 ingest job 写的 `matrix.md` 则 21/21 合规），是逐页的模型漂移。**判据对齐渲染侧的 `CALLOUT_RE`（任意 `[\w-]+`）而不是另立四种类型白名单**——精确语义是「这行若在引用块里就会成为 callout」，另立名单必与渲染侧漂移。**修复边界刻意保守**（C3）：只吸收 marker 段落、紧随的围栏/`$$`、以及 quiz 的 `---` + 一个段落；`[!diagram]` 的尾随段落**不吸收**——图注与正文论述结构完全相同、只有语义不同，猜错就是把正文塞进框里。裸 quiz 若连 `---` 都没写，会吸收带「答案：」标签的那段（复用 `quiz-separator.ts::ANSWER_LABEL_RE`，该启发式只该存在一份），好让排在后面的 quiz 护栏能发现「有答案没分隔符」。spec 见 `docs/specs/2026-09-15-bare-callout-guard.md` |
| 2026-09-15 | `createChangeset` 新增一项职责：对**页面 markdown entry** 归一数学定界符（`normalizeWikiMarkdownEntries` → `lib/math-delimiters`），把「vault 里不存在渲染管线认不出的定界符」这条不变量落在写入侧。为什么在这里：阅读页正文走 `selectionBlocks: true`，渲染端**刻意不兜底**（归一改变字符串长度会让透传到 DOM 的块级 offset 与服务端切片的原文错位），那条路封死后只剩写入侧，而本函数是 ingest / fix / curate / image-insert / commit-pending / narrow-write / page-ops / history-revert / 手工编辑保存这 13 个写入点的唯一漏斗（绕过它的正文写入只有 Subject ZIP 导入，那条在 `subjects/subject-archive.ts` 单独接）。归一在 `validateChangeset` **之前**，故「校验过的」「diff 预览的」「写下去的」是同一份内容——`services/history-tools.ts::planHistoryRevert` 的预览因此改读 `changeset.entries` 而非构造用的 `entries`（此前就已是两份，只是归一让它显形）。**判据刻意复用 `validateChangeset` 对 entry 的同一套分类（`auxiliary` 标志）**而不是自己正则匹配路径，否则「什么算页面」会有两份定义各自漂移；source sidecar 是 JSON（`\(` 在其中是合法转义序列，归一会破坏 `JSON.parse`）、资产是 base64，都不能碰。**不豁免 revert**：豁免等于给「把 `\(` 放回 vault」开后门，代价是恢复结果非字节级等同历史版本、但渲染等价。spec 见 `docs/specs/2026-09-15-math-delimiter-write-side-normalization.md` |
| 2026-09-12 | `narrow-write.ts` 的 `link` 模式新增锚点形态约束：导出 `MAX_LINK_ANCHOR_LENGTH=40`，并拒绝跨句、含 `[` `]` `\|` 的锚点（跨句判据：中文 `。！？；` 出现即算，英文 `!?;` 须后跟空白或位于末尾，**英文句点 `.` 整个不参与**——「句末的点」与「缩写的点」在无上下文片段里区分不了，判点会误杀 `St. Petersburg paradox` / `Ph.D. 学位` / `U.S. 宪法` / `Node.js` 一整类词条名，代价是放过 `He left. I stayed` 这种短跨句写法，长句由 40 字上限兜底）。三条检查排在位置类检查**之后**，否则压在 `&amp;` 这类实体上的锚点会报成「跨句」而非真因。动因是 `displayText` 不传时锚点默认就是整个 `oldString`，此前对长度与句子边界零约束。长度与跨句**两条都要**：真实案例里那条 60+ 字的锚点一个句末标点都没有（全是破折号和顿号），而「他走了。我留下」短却跨了两句。含方括号的那 4 条既有测试改判到新错误信息——仍然拒绝，只是从晦涩的「构不成完整 token」变成明确指出哪个字符；`assertCompleteStableWikiLink` 未成死代码，仍守着首尾空格那类 trim 差异（已补测试）。**注意范围**：writer/enricher 的正文不经过本函数，同样的长锚点仍可能被写出来。spec 见 `docs/specs/2026-09-12-link-ensure-anchor-constraints.md` |
| 2026-09-12 | 新增 `wikilinks::hasSameSubjectLinkTo`：把「源页是否已有指向某 slug 的同 Subject 链接」这段判据从 `services/lint-semantic-validation` 抽成导出纯函数，供 Fix 写后复检共用。判据必须同源——复检说「修好了」与下次 discovery「还报不报」一旦各写一份就会漂移成相反结论。`validateSemanticFindings` 行为逐字节不变。spec 见 `docs/specs/2026-09-11-crossref-postcondition-determinism.md` |
| 2026-09-03 | 新增 `locate-page.ts` + `page-subject-fallback.ts`：阅读页定位从 `app/(app)/wiki/[...slug]/page.tsx` 抽出并注入 repo 做内存测试；cookie subject 缺页且唯一其他 subject 拥有时直接渲染那一页（Back / 刷新回到无 `?s=` 的历史 URL 不再落到提示页）。spec/plan 见 `docs/{specs,plans}/2026-09-03-page-declared-subject.md` |
| 2026-09-02 | 定期维护（成熟度阶梯 + sweep）整体退役：`page_maturity` 启动期 DROP、maintenance settings key 清理、sweep/成熟度回写/邻居唤醒全链删除；re-enrich 手动/对话触发保留。spec/plan 见 `docs/{specs,plans}/2026-09-02-maintenance-retirement.md` |
| 2026-09-01 | P3 reshape 退役：`FIDELITY_PROFILES` 删 `reshape` 档（余三档）；`page-identity-migration` 不再迁移 rendition 正文/图片（两表已 DROP）。见 `docs/plans/2026-09-01-reshape-retirement-p3.md` |
| 2026-07-28 | 新增 `quiz-separator.ts`（`findQuizSeparatorViolations` / `repairQuizSeparator`）。动机：阅读页 quiz 折叠只认 `thematicBreak`，enricher 漏写 `---` 时答案直接剧透——实测全库 308 个 quiz 里 74 个如此。**判定必须与渲染同一套解析**，故镜像 `markdown-client.ts` 的插件集（parse+frontmatter+gfm+math）；口径刻意保守，不把「子节点数 > 2」当信号（问题+提示是合法形态）。第二种失效同样被覆盖：`> ---` 前若无空 `>` 行，CommonMark 把它解析成 **setext H2** 而非分隔符（实测 mdast 为 `[heading, paragraph]`），修复走「补空行」这条零猜测路径。修复只在原始文本行上插入，故正文逐字节保留且幂等。spec/plan 见 `docs/{specs,plans}/2026-07-28-quiz-answer-separator-guard.md` |
| 2026-07-17 | 新增顶层 Markdown 块持久化锚点；`applyChangeset` 支持持锁后的 `assertCanApply` 多点复核，选区配图取消可在写入/commit 前触发 Saga rollback；页面与图片 asset 同一 changeset |
| 2026-07-16 | 新增 `planTagBatch`：Rename 要求新标签未使用、Merge 要求目标已存在、Delete 只移除标签；精确匹配原始大小写、跳过 meta 页、正文保持不变，全部受影响页在单 changeset 中预览/批准/apply |
| 2026-07-14 | Wiki 解析边界：frontmatter 补齐 emoji/fenced code/CRLF 语义往返测试；`TitleResolver` 接收目标 Subject，indexer 与页面操作按 Subject 隔离同名 title，跨 Subject 标题正确解析到 canonical slug |
| 2026-07-14 | 页面身份迁移 Phase 3D：新增 move plan、alias 解析、当前 Subject backlink 与 source sidecar 同 commit 更新；Saga 按 marker 迁移 slug 派生缓存并重建索引，rollback/recovery/History revert 支持反向身份迁移 |
| 2026-07-14 | History 工具 Phase 3B：既有 `history.ts/revert.ts` 纯函数由共享 `services/history-tools.ts` 复用；回滚预览以当前 HEAD 生成 inverse diff，批准 apply 使用 `expectedPreHead` 与 vault mutex 拒绝陈旧计划 |
| 2026-07-13 | Wiki 窄写 Phase 2B：新增 metadata patch 与 link ensure 纯函数、共享 plan/apply/direct 内核；metadata 正文逐字保留且 title relink 同 changeset，link 只写 source page；canonical slug 在任何 HEAD/读取前阻断路径穿越，Curate Guard 增加 allowedSet 内 update cap |
| 2026-07-11 | Wiki 审批闭环 Phase 1B：新增 page-operation-plan/unified-diff 预览层，页面 create/update/patch/delete 统一 plan→apply；`applyChangeset` 支持 expectedPreHead 并在 vault 锁内、首次写入前拒绝陈旧预览 |
| 2026-07-10 | Curate allowedSet 硬边界：createCurateGuard 新增 allowedSet/isAllowed；merge 两端、split、manual delete 均受 scope 限制，Auto delete/create 固定拒绝；services/curate-tools 的 read/search/list 同步过滤 allowedSet，compile policy 再以同一集合包装上下文 |
| 2026-04-22 | 初始化 |
| 2026-04-25 | Subject：Saga 全链路注入 subjectId / `[[subject:page]]` 语法 / 跨主题校验 / commit message `[subject:<slug>]` 前缀 |
| 2026-06-22 | 新增 `relink.ts::rewriteBacklinkText`（改标题→重写同-subject backlink 文本）；接入 `PUT /api/pages` 同事务联动（④a）|
| 2026-07-16 | enrich 图片资产：`ChangesetEntry` 支持 base64 asset，`wiki-transaction` 校验并与页面同一 Saga 写入，`wiki-store.readVaultAsset` 供 `/api/assets` subject-scoped 读取 |
| 2026-06-22 | `relink.ts` 增 `repointLinksToPage`（按解析后 target slug 匹配，覆盖 title/slug-form），供 `merge-service` 合并时把指向被删页的引用重链到存活页（④b）|
| 2026-06-22 | 新增 `split-plan.ts::planSplitPages`（拆分页 slug 派生 + 兜底恰一主页）；`split-service` 拆分时复用 `repointLinksToPage` 把指向被删页的引用重指主页（④c）|
| 2026-06-22 | 新增 `revert.ts::buildRevertEntries`（回滚 inverse 条目纯函数）+ `history.ts::buildHistoryEntries`（operations 行+git 时间合成时间线条目）；供 ⑥ 版本历史/回滚 |
| 2026-06-22 | `wiki-transaction::SourceLinkOps` 升级为多源：`{ links: Array<{ sourceId; pageSlugs }>; extraStagePaths?: string[]; linkPageSource; updateSourcePageLinks; onWarning? }`；`applyChangeset` stage `affectedPaths ∪ extraStagePaths`、遍历 `links` 写 page_sources（事务内）+ `updateSourcePageLinks`（事务后各自 try/catch）；向后兼容（空 links+paths→sourceOps undefined）。供 ⑨ 把核查引用网页随同一 ingest commit 导入为 source |
| 2026-06-23 | 新增 `page-ops.ts`（`executePageMerge` / `executePageSplit`，merge/split 执行内核，无 emit/enqueue）；新增 `curate-plan.ts`（`expandScopeWithNeighbors` / `applyDecisionCaps` / `restrictToSeed` 三个纯函数）；relink.ts 与 split-plan.ts 保留不变，由 page-ops 内部调用 |
| 2026-06-24 | 文档：测试与质量小节更新为实际覆盖（9 文件） |
| 2026-06-30 | `page-ops.ts` 新增 `executePageDelete`/`executePageCreate`（对话工具内核，无 emit/enqueue，Saga 事务）；`page-identity.ts` 新增 `deriveUniqueSlug(title, existingSlugs)`（create/split 共用唯一 slug 派生，冲突自动加后缀）；新增 `page-identity`/`page-ops-create-delete` 单测覆盖 |
| 2026-06-30 | `curate-plan.ts` 重构：新增 `createCurateGuard({ seedSet, caps })` 工具层硬护栏（caps≤5×4 + seed 强制 + auto 禁 create + 保护页），退休 `applyDecisionCaps`/`restrictToSeed`（原结构化流水线护栏，已由 guard 取代） |
| 2026-06-30 | `page-identity.ts` 新增 `META_PAGE_SLUGS`（内置系统页 index/log 单一源）；`indexer`/`curate-plan` 及 services 层（`lint-deterministic`/`reenrich-enqueue`/`curate-service`/`page-write`）原本各持的 `['index','log']` 副本（`META_SLUGS`/`GUARD_META`/`ORPHAN_EXCLUDE_SLUGS`/`PROTECTED_SYSTEM_PAGES`）统一引用此常量；`expandScopeWithNeighbors` 形参 `metaSlugs` 收紧为 `ReadonlySet<string>`（curate follow-up B）|
| 2026-06-30 | `page-ops.ts` 新增 `executePageUpdate(jobId, subject, {slug, body, summary?, tags?})`（update 内核：保留 title/created、替换正文、覆盖 tags/summary、坏链与残留 unresolved-wikilink 一律抛错不落盘）；新增 `page-ops-update` 单测（Spec 3）|
| 2026-07-06 | Saga 提交点原子性（roll-forward 恢复，T1.1）| `commitVaultChanges` message 追加 `[cs:<changesetId>]` 确定性标记；`git-service.ts` 新增 `findCommitWithMarker(marker, sinceSha?)`（在 `sinceSha..HEAD` 范围内查找标记提交——并发调度下本 changeset 的提交可能已被后续提交盖过，不能只看 HEAD）；新增 `recovery.ts::recoverPendingOperation(changeset)` 三分支恢复（范围内找到标记提交→前滚，postHead=该提交哈希+applied+幂等重索引；没找到且 HEAD===preHead→常规 `rollbackChangeset`；没找到且 HEAD!==preHead→**不** `restoreToHead`（避免冲掉后续提交），只标 `rolled-back` 终态+告警）；`worker-entry.ts` 启动扫描 pending operations 改调此函数（原先一律 `rollbackChangeset` 会把已提交成功的变更连同崩溃时序问题一起静默回退丢数据）；`wiki-transaction.ts` 导出 `collectTouchedSlugs` 供恢复模块复用；新增 `recovery.test.ts`（真实临时 vault git 仓库 + 真实临时 SQLite，覆盖三分支 + 并发盖过场景）|
| 2026-07-06 | 回滚补偿完整化：page_sources / sidecar（T1.2）| `sourcesRepo.linkPageSource` 改为返回 `boolean`（本次是否真正新插入，命中已存在的 `(subject,page,source)` 行返回 `false`）；新增 `sourcesRepo.unlinkPageSource(subjectId,pageSlug,sourceId)`（单行删除，供回滚补偿）；`SourceLinkOps` 加可选 `unlinkPageSource`；`applyChangeset` 在事务内收集本次真正新插入的 `insertedSourceLinks` 清单，失败时把清单+`unlinkPageSource` 一并传给 `rollbackChangeset(changeset, compensation)`——只删本次新插入的行，预先存在的行（重复 ingest 场景）不受影响；`sourceOps.updateSourcePageLinks`（sidecar `.llm-wiki/sources/<subject>/*.json`）调用时机从"索引事务后、git commit 前"挪到"git commit 成功 + `operations.applied` 落库之后"——commit 已代表 page_sources 生效，sidecar 只是旁路缓存，失败不该牵连已提交的 changeset；顺序调整后 commit 前从不触碰 sidecar 文件，天然无需回滚补偿。已知限制：`recovery.ts` 分支②（commit 从未发生）复用 `rollbackChangeset(changeset)` 时不传 compensation（崩溃恢复重建的 `Changeset` 不携带 insertedSourceLinks 清单）——若进程恰好在 `linkPageSource` 事务提交后、git commit 前崩溃，重启回滚不会清理这批 page_sources 行，可由后续 rebuild/lint 兜底；此窗口极窄且不在本任务范围|
| 2026-07-06 | T1.4 统一保真护栏：新增 `rewrite-fidelity.ts::checkRewriteFidelity` + `FIDELITY_PROFILES`（四档 `supplement`/`merge-update`/`fix`/`reshape`），wikilink 提取复用 `wikilinks.ts::extractWikiLinks`；fix/reshape/re-enrich supplement 三条既有护栏改调此模块（退役各自独立实现）；ingest merge-update（orchestrator 写更新页）首次接入长度/链接/heading 护栏 |
| 2026-07-09 | `page-ops.ts::executePageUpdate` 支持改标题：新增 `title?` 参数，标题变化时取本 subject 内 backlinks 逐个用 `relink.ts::rewriteBacklinkText` 重写引用文本（排除自引用），随原页更新一并进同一个 Saga 事务；返回值新增 `referencesUpdated`（无标题变化恒为 0）。供 fix 与新接入的问答（Ask AI）`wiki_update` 工具复用 |
| 2026-07-10 | 新增 `page-ops.ts::executePagePatch(jobId, subject, {slug, edits})` + 纯函数 `applyPatchEdits(body, edits)`（仿 Claude Code Edit 工具语义：逐组 old_string/new_string 必须在当前正文中精确唯一出现，任一组失败整批不落盘）；`executePagePatch` 拼出完整新正文后委托 `executePageUpdate`，继承 Saga/坏链拒绝/单 commit，只动 body。供对话式 `wiki.patch`（fix + query 两个 runner）复用；相较整页 `wiki.update`，局部替换风险面更小，故服务层包装 `patchPageInSubject` **不接忠实度护栏** |

---

_生成时间：2026-04-22 00:25:29_
