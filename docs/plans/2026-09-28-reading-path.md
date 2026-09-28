# 主题学习路线 实现计划

- spec：[docs/specs/2026-09-28-reading-path.md](../specs/2026-09-28-reading-path.md)
- 分支：`feat/reading-path`（worktree `.claude/worktrees/reading-path`）
- 纪律：每个任务先写失败测试并跑红，再写实现跑绿；每个任务一个提交；任务结束跑该任务涉及的测试文件，阶段结束跑全量。
- 推进顺序：先并存加新（T1–T6 纯新增，不改现有行为）→ 原子切换（T7–T8 index 与 ingest 切到路线顺序）→ 外围接入（T9–T14）→ 文档与真实验证（T15–T16）。

## 阶段 A：并存加新（不改变现有行为）

### T1 frontmatter `pathSummary` 往返

- 改：`src/lib/contracts.ts::WikiFrontmatter` 加 `pathSummary?: string`；`src/server/wiki/frontmatter.ts` 的 `parseFrontmatter` / `serializeFrontmatter` 按 `summary` 同样方式处理。
- 测：`src/server/wiki/__tests__/frontmatter*.test.ts` 新增——有 `pathSummary` 时 parse → serialize 保留；无时不写出该键；非字符串值 `String()` 化。
- 验收：spec 成功标准 7。

### T2 路由配置新增 `contextWindow` / `fullRerankLimit`

- 改：`src/server/llm/config-schema.ts::LLMRouteConfigSchema` 加两个可选正整数；`ResolvedTaskRoute` 加对应可选字段；`src/server/llm/task-router.ts::resolveTask` 显式拷贝（defaults < task < override）；`llm-config.schema.json` 的 `taskRoute` 加两个属性。
- 测：`task-router` 测试——task 层设置可解析、override 覆盖、未设为 `undefined`；`config-example.test.ts` 若对 schema JSON 做字符串检查则补断言。
- 注意：新字段不得进入 AI SDK 调用参数（确认 `provider-registry` 构造调用参数时是白名单拷贝，否则显式剔除并加测）。

### T3 纯函数核心 `src/server/reading-path/`

新目录，全部纯函数、零 I/O：

- `capacity.ts::computeCapacity({ maxTokens, contextWindow = 32_000, fullRerankLimit = 80, fixedPromptTokens, fullItemTokens[], titleItemTokens[], outputTokensPerSlug })` → `{ n, nTitle, k }`。
  - 输入预算 = `contextWindow − maxTokens − fixedPromptTokens`；按实际条目 token 数（调用方用 `source-chunker.ts::countTokens` 计）累加求可容纳篇数；输出预算 = `maxTokens` 可容纳的 slug 数（留 20% 余量）。
  - `n = min(输入可容纳, 输出可容纳, fullRerankLimit)`；`nTitle` 同口径但条目为 slug+标题、无质量上限；`k = min(20, 输入可容纳)`。
- `order.ts`：
  - `repairOrder(proposed, allSlugs, previousOrder)` → 排列：丢未知 / 重复；缺失页按 `previousOrder` 中的相对位置补回（插在其在旧序里前驱之后）；旧序也没有的按标题追加末尾。
  - `applyPlacements(order, placements: { slug, after: string | null }[], allowedAnchors)` → 新序；锚点不在集合 → 追加末尾并返回 warning 列表。
  - `pruneOrder(order, liveSlugs)`。
- `sort.ts::sortByReadingPath(pages, order)` → 按清单排；不在清单的按标题追加末尾；清单中失效 slug 忽略。保证输出与输入集合相同（完整性）。
- 测：`src/server/reading-path/__tests__/{capacity,order,sort}.test.ts`，覆盖缺省值、`contextWindow` 小于 `maxTokens` 时 n=0、`fullRerankLimit` 生效、未知 / 重复 / 缺失修复、锚点非法、完整性。
- 验收：spec 成功标准 4、5。

### T4 清单存储与 Saga 白名单

- 新：`src/server/reading-path/store.ts`——`readingPathRelPath(subjectSlug)` = `.llm-wiki/reading-path/<slug>/order.json`；`parseReadingPathFile(raw)`（缺失 / 非法 / 版本不符 → 空清单，不抛）；`readReadingPath(subjectSlug)`（读 vault 文件）；`buildReadingPathEntry(subjectSlug, order, existed)` → auxiliary `ChangesetEntry`（`auxiliaryKind: 'reading-path'`）。
- 改：`src/lib/contracts.ts` 的 `auxiliaryKind` 联合加 `'reading-path'`；`src/server/wiki/wiki-transaction.ts` auxiliary 分支按 kind 校验路径 `^\.llm-wiki/reading-path/<subject>/order\.json$`，内容走既有 JSON 解析校验；确认 `revert.ts::buildRevertEntries` 透传 kind。
- 测：store 解析容错；`validateChangeset` 接受合法路径、拒绝他 subject 路径与错误文件名；apply 后文件落盘且进同一 git commit（沿用 wiki-transaction 既有测试夹具）。

### T5 提示词 `src/server/llm/prompts/reading-path-prompt.ts`

- `PathSummarySchema = { pathSummary: string }` + `PATH_SUMMARY_SYSTEM_PROMPT` + `buildPathSummaryUserPrompt({ title, body }, ctx)`：一句话、约 50 字内、讲什么 / 依赖什么 / 为什么铺路；正文超长时截断（按 token 上限）。
- `FullOrderSchema = { order: string[] }` + system + `buildFullOrderUserPrompt({ currentOrder, items: { slug, title, pathSummary }[], newSlugs }, ctx)`：明确「只插入新页，旧页仅在确有必要时移动」、只输出给定 slug、不编号。
- `PlacementSchema = { placements: { slug, after: string | null }[] }` + system + `buildPlacementUserPrompt({ anchors: { slug, title }[], newItems: { slug, title, pathSummary }[] }, ctx)`（标题全景与检索兜底共用，anchors 按当前顺序）。
- 测：`src/server/llm/prompts/__tests__/reading-path-prompt.test.ts`——语言指令、当前顺序与新页标记出现在 prompt、截断生效。

### T6 服务 `src/server/services/reading-path-service.ts`

- `generatePathSummaries(subject, pages: { slug, title, body }[], opts)` → `Map<slug, string>`：逐页 `generateStructuredOutput('reading-path:summary', …, { usageSubjectId, abortSignal, schemaRetries: 2 })`；单页失败跳过并收集 warning，不抛。
- `computeReadingPath({ subject, pages: { slug, title, summary, pathSummary? }[], previousOrder, newSlugs, abortSignal })` → `{ order, mode: 'full' | 'title' | 'retrieval' | 'none', warnings }`：
  - `resolveTask('reading-path:order')` 取预算 → `computeCapacity`；缺 `pathSummary` 兜底「标题 + 截断 summary」。
  - `newSlugs` 为空且无失效条目 → `mode: 'none'`，返回修复后的旧序、零 LLM 调用。
  - 页数 ≤ n → 整体重排 → `repairOrder`；≤ nTitle → 标题全景 placements → `applyPlacements`；否则 `hybridRankSlugs` 取候选（每新页，并集，召回不足用旧序末尾补足）→ placements。
  - LLM 抛错直接上抛（由调用方按 D8 处置），`AgentCancelled` / abort 穿透。
- 测：mock `generateStructuredOutput` 与 `hybridRankSlugs`，覆盖三种 mode 的选择、`none` 零调用、兜底摘要、非法输出被修复、检索召回不足补足。

## 阶段 B：原子切换

### T7 index.md 切到路线顺序

- 改：`src/server/wiki/meta-pages.ts::renderIndexPage(pages, opts)` 增加 `opts.order`，按 `sortByReadingPath` 输出扁平列表（去 tag 分组、无编号，条目格式不变）；intro 改为「按推荐学习顺序排列」一类文案（zh / en）；`INTRO_PATTERNS` 同时识别新旧两版；删除不再使用的分组 / `UNCATEGORIZED` / `compareByTitle`（若无其他使用方）。
- 测：更新 `meta-pages.test.ts`（顺序遵循 order、无 `##` 分组、无编号、未入清单页追加）；`subject-meta-sync.test.ts` 与 `patch-route.test.ts` 新增「新版 intro 被改名识别」「旧版 intro 仍被识别」。
- 验收：spec 成功标准 3（index 部分）。

### T8 ingest 收尾接入

- 改：`src/server/services/ingest-service.ts::finalizeIngest`：
  1. 对 `ctx.pending` 中本批 wiki 页（create / update，排除 meta / auxiliary）读最终正文 → `generatePathSummaries` → 回写 entry frontmatter 的 `pathSummary`；
  2. `readReadingPath` → `computeReadingPath({ newSlugs: 本批新建 slug })`；
  3. `renderIndexPage(pages, { ...renderOpts, order })`；`supplied` 追加清单 auxiliary entry，与 index / log 同一次 `commitPending`；
  4. 第 2 步抛错（非取消类）→ `ctx.emit('ingest:warn', …)`，用 `repairOrder(旧序 + 新页末尾)` 继续提交（D8）；第 1 步单页失败只 warn。
- 测：`ingest-finalize-*.test.ts` 新增——提交内容含 `pathSummary` 与清单文件；index 按清单排；排序抛错时 ingest 成功、旧序保留、新页在末尾、有 `ingest:warn`（成功标准 6）；取消穿透。

## 阶段 C：外围接入

### T9 subject 生命周期

- 改：`src/app/api/subjects/[id]/route.ts` DELETE 与 `src/app/api/reset/route.ts`（单 subject 与全量两支）的 stage / commit 路径加 `.llm-wiki/reading-path/<slug>`（全量加 `.llm-wiki/reading-path` 根）；`subject-archive-core.ts` 的 `ARCHIVE_DIRS` 加 `reading-path` 并在 `mapEntryToVaultRelPath` 映射到 `.llm-wiki/reading-path/<slug>/…`；`subject-archive.ts::subjectVaultDirs` 与导入提交路径同步。
- 测：删除 / reset 后文件消失且进 commit；ZIP 导出含 `reading-path/order.json`，带 `slugOverride` 导入后落在新 slug 路径。

### T10 `reading-path` job

- 改：`src/lib/contracts.ts` job type 联合加 `'reading-path'`；`jobs-panel-state.ts::jobTypeVerb` 与 i18n `jobs.activity.*`（zh / en）；新 handler `src/server/services/reading-path-job.ts` 在 `worker-entry.ts` 注册。
- `enqueueReadingPath(subjectId)`：`queue.getOrCreateJobAtomic`，matcher 只认同 subject `pending` 的同类 job。
- handler：`captureSubjectMutationEpoch` → 读全部非 meta 页（vault 正文 + frontmatter）→ 为缺 `pathSummary` 的页 `generatePathSummaries`（分批，写回 frontmatter）→ `computeReadingPath`（`newSlugs` = 不在旧清单中的页）→ `renderIndexPage` → `getVaultHead` 后 `createChangeset` / `validateChangeset` / `applyChangeset(..., { expectedPreHead })`，`ActionStalePreviewError` 重读重试一次（照 `subject-meta-sync.ts::syncOnce`）；无变化零写入。
- 测：去重（已有 pending 不再入队、running 时可入队）；handler 补摘要 + 写清单 + 重渲染 index；无变化零 commit；并发提交导致 stale 时重试后不丢条目（先写复现测试）；LLM 失败 job 失败可见。

### T11 非 ingest 建页路径挂钩

- 在以下位置 `enqueueReadingPath(subject.id)`（与既有 `enqueueEmbedIndex` 相邻）：`page-write.ts::createPageInSubject`（`:119`）、`query-service.ts` save-to-wiki 恢复分支（`:311`）、`curate-tools.ts` createPage（`:118` 后）、`pending-action-finalizer.ts` 的建页与 history revert finalizer（同事务内）、`src/app/api/history/[id]/revert/route.ts`（`applyPlannedHistoryRevert` 后，仅当逆操作含 create）。
- 测：各路径 spy `enqueueReadingPath` 被调用一次；update / patch 路径不调用。

### T12 `/api/pages` 与侧边栏

- 改：`src/app/api/pages/route.ts` 以 `readReadingPath` + `sortByReadingPath` 排序非 meta 页（meta 页位置不变）；`sidebar.tsx` 去掉 `visiblePages` 的 `title.localeCompare`，组间排序改为「组内首篇在返回序中的位置」（抽纯函数 `orderGroups` 便于测试）。
- 测：路由测试——按清单顺序返回、清单缺失时按标题、失效 slug 不报错；`orderGroups` 单测。
- 验收：spec 成功标准 3（侧边栏部分）。

### T13 re-enrich 重生成 `pathSummary`

- 改：`reenrich-service.ts` 提交前对被改写页调用 `generatePathSummaries` 并回写 frontmatter；失败只 warn。不触发重排。
- 测：re-enrich 提交内容含新 `pathSummary`；生成失败时照常提交。

### T14 存量回填脚本

- 新：`scripts/backfill-reading-path.ts`：默认 dry-run 列出各 subject 页数与缺摘要数；`--apply` 为每个 subject 调 `enqueueReadingPath`（worker 执行）。`package.json` 加 `vault:backfill-reading-path`（`node --env-file-if-exists=.env --env-file-if-exists=.env.local --import tsx …` 格式）。
- 测：`scripts/__tests__/backfill-reading-path.test.ts` 覆盖纯函数（统计 / 选择 subject）。

## 阶段 D：文档与验证

### T15 文档

- `src/server/services/CLAUDE.md`、`src/server/wiki/CLAUDE.md`、`src/server/llm/CLAUDE.md`（两个 task 与新配置字段）、`src/components/CLAUDE.md`（侧边栏排序）、`AGENTS.md` 关键决策表加一行、`CHANGELOG.md`、`llm-config.example.json` 列出 `reading-path:*`（同步 `config-example.test.ts`）。

### T16 全量验证与真实走查

- `npx tsc --noEmit -p tsconfig.json`、`npm run lint`、`npx vitest run` 全绿（成功标准 8）。
- **真实数据走查前先问 Nick**：在真实 vault 上跑 `vault:backfill-reading-path --apply` + worker，人工审阅「基础乐理」与「线性代数」顺序（成功标准 1）；对「基础乐理」连续重排 3 次记录顺序与 Kendall τ（成功标准 2）；结论写入 spec「验证记录」。
- 合并前按约定派干净上下文子代理，只给 spec 与 commit 范围 diff 做独立评审。
