# Plan：URL 采集失败不落库 + 孤立来源一次删除成功

- 日期：2026-09-05
- Spec：`docs/specs/2026-09-05-failed-url-ingest-no-source-row.md`
- 分支：`fix/failed-url-ingest-no-source-row`（worktree 隔离）

任务按「最小可独立测试 + 可独立评审」拆分，T1 与 T2/T3 无耦合，可各自成 commit。

---

## T1 — 删除孤立来源只提交 git 已跟踪路径（对应 D-无 / C4、C6）

**失败测试（先写）**
- 新增 `src/app/api/sources/[id]/__tests__/route.git.test.ts`：真实 git-service + 临时
  `VAULT_PATH`，只 mock auth/subject/sources-repo/jobs-repo。造一个 URL 型 source
  （只有 sidecar 已提交，无 `raw/...` 文件），调 DELETE。
  - 期望：`status === 200`，sidecar 从工作区与 index 消失，产生一条 commit。
  - 修复前：`git add` fatal → 500，且 `deleteSource` 已被调用（复现「删了却报错」）。
- 在既有 `route.test.ts` 增补：commit 的路径清单只含已跟踪项。

**实现**
- `src/app/api/sources/[id]/route.ts`：删文件后用 `listTrackedVaultFiles(candidates)`
  过滤，非空才 `commitVaultChanges(msg, tracked)`，为空跳过 commit。

**验证**：`npx vitest run src/app/api/sources` + 真实实例上删一条 URL 型孤立来源。

---

## T2 — URL 采集失败回滚 source（对应 D1、D2、D5、C1、C2、C3）

**失败测试（先写）**
- `src/server/services/__tests__/ingest-service.*.test.ts`（沿用既有 ingest handler 测试骨架）：
  1. URL 型 source，`loadSourceForIngest` 抛普通错误 → job 抛错前删掉 source 行 + sidecar，
     并在 result 记 `sourceRolledBack: true`；
  2. 同样场景但 source 有 `page_sources` 关联 → **不删**；
  3. `UrlAuthenticationRequiredError` → **不删**，`ingest:auth-required` 事件照发；
  4. raw 型 source 抓取/解析失败 → **不删**；
  5. 失败发生在 LLM 阶段（`loadSourceForIngest` 成功之后）→ **不删**。

**实现**
- `ingest-service.ts` 的 `loadSourceForIngest` catch 分支：按上述条件调用统一的
  `rollbackFailedUrlSource()`（放 `src/server/sources/` 下，含零引用校验 + `deleteSource` +
  `deleteRawSourceFiles`），并把回滚事实带进抛出的错误/结果。
- `persistSourceAndEnqueueIngest`：URL 分支在 job params 写入 `originUrl`（D3 的重试要用）。

**验证**：`npx vitest run src/server/services src/server/sources` + 实例上提交一个坏 URL。

---

## T3 — 回滚后的 job 可重试（对应 D3、D4）

**失败测试（先写）**
- `src/app/api/jobs/[id]/__tests__/retry.test.ts`（无则新建）：
  1. job `failed` + `resultJson.sourceRolledBack` + params 有 `originUrl`，source 行不存在
     → 重建 source 行、params 的 `sourceId`/`filename` 被更新、返回 202；
  2. 无 `sourceRolledBack` 标记而 source 不存在（用户在健康页主动删的）→ 仍 409；
  3. source 还在 → 走原有 `requeue`，行为不变。

**实现**
- `src/app/api/jobs/[id]/retry/route.ts`：在既有「source 不存在 → 409」守卫前加分支，
  命中 D4 标记时 `saveUrlSource()` 重建 + `queue.requeueJobWithParams()` 打 params 补丁。

**验证**：`npx vitest run src/app/api/jobs` + 实例上「坏 URL → 失败 → 改好可访问 → 重试」全链路。

---

## 收尾

1. 合并前派干净上下文子代理，按 commit 范围 + 本 spec 独立评审。
2. 全量 `npm test` + `npx tsc --noEmit`，输出回填进 spec 的验证记录。
3. `--no-ff` merge 成一个回合。
