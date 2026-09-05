# Spec：URL 采集失败不落库 + 孤立来源一次删除成功

- 日期：2026-09-05
- 触发：Nick 报「一是采集失败也会把来源直接落库，应该只有采集成功才落库；二是在健康页面删除孤立来源时，需要重复触发两次才能正常删除」
- 关联：`docs/specs/2026-07-20-url-authenticated-ingest.md`、`docs/specs/2026-07-21-failed-url-auth-explicit-choice.md`、`docs/specs/2026-07-30-health-row-actions-unblock.md`

---

## 一、现状与根因（本轮实测）

两个症状是同一条链的前后段：URL 采集失败留下孤立 source，用户去健康页删它又删不掉。

### 症状一：采集失败仍落库

`/api/ingest`（`src/app/api/ingest/route.ts:137`）在**入队前**调
`persistSourceAndEnqueueIngest()` 写入 `sources` 行 + `.llm-wiki/sources/<subject>/<id>.json`
sidecar，抓取则发生在 worker 的 `loadSourceForIngest()`（`ingest-service.ts:120`）。
抓取失败 → job `failed`，source 行留下且零 `page_sources` 关联 →
`lint-deterministic.ts:232` 的 `listUnreferencedSources()` 把它报成 `orphan-source`。

URL 型 source 从不写 `raw/<subject>/<filename>`：`saveUrlSource()`（`source-store.ts:165`）
只写 sidecar，正文靠 worker 抓取后存 reader text。实测本地库 4 条 `kind=url` 的 source，
对应 raw 文件全部 MISSING。

### 症状二：删孤立来源要触发两次 —— 删完 DB 行才在 git 步抛错

`DELETE /api/sources/[id]`（`route.ts:52-68`）在 vault 锁内依次执行
`deleteRawSourceFiles()` → `sourcesRepo.deleteSource()` → `commitVaultChanges(msg, [
raw/<subject>/<filename>, .llm-wiki/sources/<subject>/<id>.json, .llm-wiki/sources/<id>.json ])`。
`commitVaultChanges` 里是 `git.add(files)`（`git-service.ts:80`），而 **git 对任一未匹配
pathspec 会整体 fatal**，实测：

```
$ git add "raw/nope/definitely-missing-file.md"
fatal: pathspec 'raw/nope/definitely-missing-file.md' did not match any files   # exit=128
```

URL 型 source 的 `raw/...` 从未存在过（未跟踪），legacy 平铺 sidecar
`.llm-wiki/sources/<id>.json` 现也基本不存在 —— 于是 add 抛错 → 路由返回 500，
**但 `deleteSource()` 已经执行过，行已经没了**。前端 `health-view.tsx:1192` 落进 catch，
不写 `handledSourceIds`、不刷 lint，行照旧留在列表；第二次点击拿到 404，被
`readDeleteSourceResult()` 判为 `already-deleted` 才把行摘掉。这就是「要触发两次」。

---

## 二、目的

1. 采集不成功就不留痕：拿不到原文的 URL 不在 `sources` 里留行，健康页不再冒出这类孤立来源。
2. 删除孤立来源一次成功：不再出现「DB 行已删、接口却报错、要点第二次」。
   （崩溃点落在提交与删行之间时是「文件没了、行还在」，第二次 DELETE 能自愈。）

## 三、决策（2026-09-05 盘问，Nick 拍板）

| 编号 | 议题 | 结论 |
|------|------|------|
| D1 | 「采集失败」的边界 | **只算取原文那一步**：抓取/正文提取失败（超时、4xx/5xx、解析不出文本）回滚 source；**401/403 的 `UrlAuthenticationRequiredError` 除外**——那条路径要靠 source 行还在，等用户补 cookie 重试；进入 LLM 规划/写入后再失败也保留（原文已到手，重试不必重抓） |
| D2 | 回滚适用入口 | **只回滚 URL 型**。本地上传/粘贴笔记的原文在请求里就已落盘，解析失败保留 raw 文件与 source 行，由用户决定处置 |
| D3 | 失败 job 的归宿 | **保留 job**；重试改为「重新抓取同一 URL」：job params 带 `originUrl`，重试时若 source 已回滚就重建 source 行再 requeue |
| D4（实现判断） | 怎么区分「回滚掉的」与「用户在健康页主动删掉的」 | 回滚时在 `job.resultJson` 写 `sourceRolledBack: true`。只有带这个标记的 job 才走重建重试；用户主动删源仍维持现有 409「已删除，请重新发起」 |
| D5（实现判断） | 回滚的安全条件 | 仅当该 source **零 `page_sources` 关联**才删。URL 相同的 source 会被 `saveUrlSource` 复用既有行，若它此前已成功摄入并挂着页面引用，本次抓取失败绝不能把它删掉 |

## 四、约束

- C1 回滚必须发生在「已确认取原文失败」之后、且只针对本 job 的 source；不得扩大到同 subject 其它行。
- C2 回滚同时清 sidecar 文件。该 sidecar 在采集成功前未进 git（`commitPending` 才 stage），故只做 fs 删除，不产生 commit。
- C3 鉴权挑战（401/403）路径的行为一字不改：`url-auth` 补凭据后重试仍能命中原 source。
- C4 DELETE 只把「git 已跟踪」的路径交给 `git add`；没有可提交路径时跳过 commit 而不是报错。仓库已有 `listTrackedVaultFiles()` 这一习惯用法（`source-dedup-cleanup.ts` 在用）。
- C5 不放宽 DELETE 既有的两道守卫（`already-referenced` 409、`in-flight` 409）。
- C6 `commitVaultChanges` 的通用语义不改（不静默吞掉调用方写错的路径），过滤放在删除这个调用点。

## 五、成功标准

1. 提交一个抓不到的 URL（DNS 失败 / 404）：job 记 `failed`，`sources` 表无新增行，
   `.llm-wiki/sources/<subject>/` 无残留 sidecar，健康页跑 lint 不出 `orphan-source`。
2. 该失败 job 在工作台点重试：重建 source 行并重跑；URL 恢复可访问时能正常摄入成页。
3. 401/403 的抓取失败：source 行保留，`url-auth` 补 cookie 后重试成功（既有测试不变绿）。
4. 已成功摄入过、被页面引用的同 URL source，重新摄入抓取失败时**不被删除**。
5. 健康页删除 URL 型孤立来源：**一次**点击（armed 确认后）即 200，行立即消失，无 500。
6. 删除 raw 型孤立来源：raw 文件与 sidecar 照旧被删并进同一 commit。

---

## 六、验证记录（2026-09-05）

### 自动化

- `npx vitest run` → **356 files / 3221 tests 全绿**；`npx tsc --noEmit` 退出 0。
- 复现证据：新增的 `src/app/api/sources/[id]/__tests__/route.git.test.ts`（真实 git + 临时 vault）
  在修复前 3 条用例全部 500（且 `deleteSource` 已被调用），修复后全绿。

### 真实实例（隔离 vault + 独立 DB，:3099）

| 场景 | 结果 |
|------|------|
| 提交抓不到的 URL | job `failed`；`sources` 表 **0 行**；sidecar 目录空；事件流有 `ingest:source-rolled-back`；`result_json.error.sourceRolledBack = 1`；`params_json.originUrl` 已落 |
| 该 subject 跑一次 lint | `{"findings":[],"mode":"discovery"}` —— **不再冒出 orphan-source** |
| 对该 failed job 点重试 | 202，params 里 `sourceId` 换成重建出的新行；worker 重新抓取、再次失败、再次回滚，无残留 |
| 删除 URL 型孤立来源（真实 sidecar 已进 git） | **一次** DELETE → 200 `{"deleted":true}`；DB 行删除；sidecar 删除并产生 `[subject:general] Delete orphan source …` 提交；`git status` 干净 |
| 取原文成功、下游失败 | 提交 `https://example.com/` 后抓取与切块成功、planner 阶段 LLM 失败 → **source 行保留**（`sources=1`），符合 D1 边界 |

### 偏差与未覆盖

- **Research child 不参与回滚**（实现期判断，非 D1 的一部分）：其 `sourceId` 是 delivery
  lineage 的锚，删掉会与 provenance 状态机对不上。因此经 Research 导入的 URL 若抓取失败，
  仍会留下孤立来源，由既有 provenance 对账与 Health 处置负责。
- **完整成功摄入未跑通**：本机 `llm-config.json` 指向的模型被供应商拒绝
  （`unknown provider for model claude-opus-4-8`），与本次改动无关。取原文成功一侧的
  边界已由上表最后一行证明。

---

## 七、评审处置（2026-09-05，干净上下文子代理按 commit 范围独立评审）

### Critical

**C-R1 已修** —— 回滚打在了「worker 还会自动重试」的错误上。`url-fetcher.ts:153` 抛的是
`Fetch failed: HTTP <status>`，命中 `worker.ts::isRetryableError` 的 `fetch failed` 关键字，
于是 job 会被 requeue；而 source 行此刻已被删掉，下一次尝试直接死在 handler 顶部的
「Source not found」，`failJob` 整体覆盖 `result_json` 又把回滚标记抹掉 —— 手动重试从此只剩 409，
且本来靠自动重试能跨过去的 503/抖动变成必败。

修法：回滚前先用真实的 `decideJobFailureAction(error, job.attemptCount, MAX_RETRIES)` 判定
本次失败是否终态，只在 `'fail'` 时回滚（`MAX_RETRIES` 因此导出）。ingest 测试改为
`importOriginal` 保留真实重试判定，并加两条用例（有额度不回滚 / 最后一次回滚）。
第六节的原验证用的是 DNS 失败 URL（非可重试错误）才没暴露这条，已按 404 场景重跑，见第八节。

### Important

**I-R1 已修** —— 回滚缺少 DELETE 端点那道 in-flight 守卫，且「零引用」是先查后删。
同一 URL 提交两次会复用同一 source 行（ingest 默认并发 2），A 抓取成功正要写 `page_sources`、
B 抓取失败判「零引用」把行删了，就会留下悬挂关联（`page_sources.source_id` 无外键）。
改为 `sourcesRepo.deleteUnusedSourceAtomic()` —— 零关联、无其它在途 ingest job 与删除同属
一条语句，返回是否真的删了；回滚只在删成功后才动文件。真实 SQLite 用例见
`src/server/db/repos/__tests__/sources-repo-atomic-delete.test.ts`。

**I-R2 已修** —— 重试重建时 `saveUrlSource` 对同 identity 会**复用既有行并清空 parsedAt**，
若那条行已被别的途径重新建起来甚至已成功摄入，就等于绕过 reingest 的 already-referenced /
in-flight 守卫。改为重建前先 `getSourceByIdentity` 查一次，已存在则 409 让用户走重新摄入。

### Minor

| 编号 | 结论 |
|------|------|
| m1 | `requeueJobWithParams` 不清 `result_json`、不重置 `attempt_count`：手动重试后的 pending job 仍挂着上一次的 `sourceRolledBack`，且自动重试额度已用完（实测重建重试后 attempt=4 一次即终态）。**不改** —— 这是 reingest 等既有调用方共用的语义，改动面超出本次范围 |
| m2 | **已修**：`ingest:source-rolled-back` 加进 `use-job-stream.ts` 的 `namedEventTypes`，否则实时流收不到（与 `ingest:url-refreshed` 同病） |
| m3 | **已修**：重建重试显式丢弃旧 `sourceAuthGrantId`（绑定老 sourceId，必然解不开），密文由 TTL 回收 |
| m4 | **已修**：落点以 `:(literal)` 前缀交给 `ls-files`，文件名里的 `* ? [` 不再被当 glob 展开 |
| m5 | **已修**：补真实 SQLite 用例覆盖「零引用/无在途 job 才删」这道唯一的安全屏障，不再全靠 mock |
| m6 | **已修**：第六节验证按 404 URL 重跑，见第八节 |
| m7 | **已修**：第二节的「要么整体成功，要么什么都没删」改成准确表述 |

评审同时确认无问题的三处：`failJob` 新增字段只写一个布尔常量、不带来源内容或凭据；
`sourceRolledBack` 解析对畸形 result 一律回落既有 409；Research child 的排除两侧判定一致。

## 八、评审后复验（2026-09-05）

- `npx vitest run` → **357 files / 3230 tests 全绿**；`npx tsc --noEmit` 退出 0。
- 真实实例（同前，:3099，全新 vault + DB），提交稳定返回 404 的
  `https://www.iana.org/definitely-missing-weftwise-test`：

| 观察点 | 结果 |
|------|------|
| 前两次尝试 | 事件流 `ingest:start → ingest:parsing → job:retrying` ×2，其间 `sources=1` —— **自动重试期间 source 保住了**（修前会在第一次就删掉） |
| 第三次（终态） | `ingest:source-rolled-back → job:failed`，`attempt_count=3`，`sources=0`，`result_json.error.sourceRolledBack=1` |
| 手动重试 | 202，params 换成重建的新 sourceId；重抓再次 404 → 再次回滚，sidecar 目录空、`sources=0` |
| 删除 URL 型孤立来源（`:(literal)` 生效后复验） | 一次 DELETE → 200，行删除、sidecar 删除并提交，`git status` 干净 |
