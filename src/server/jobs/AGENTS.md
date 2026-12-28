[根目录](../../../AGENTS.md) > [src](../../) > [server](../) > **jobs**

> 一旦本文件夹内的队列契约、并发调度、租约心跳、事务边界或 SSE 协议发生变化，请同步更新本文档。

# `src/server/jobs/` — 异步任务队列

## 模块职责

基于 SQLite `jobs` / `job_events` 表提供持久化任务队列、独立 Worker 进程调度与 SSE 实时/历史事件流，支撑所有长耗时后台任务，无需外部消息中间件。

## 核心约束与边界

- **进程边界**：独立 Worker（`src/server/worker-entry.ts`）通过 `startWorker(pollMs)` 轮询执行；Web 仅通过 `queue.enqueue(...)` 入队，不启动轮询。
- **并发调度**：`runningJobs` Map + 纯函数 `decideClaim(runningTypes, ingestLimit)` 三态决策——Ingest 之间可并发（上限实时读取 `app_settings.ingestConcurrency`，默认 2、范围 1–4），每轮按剩余名额连续领取，采集结束后合并空位并按最新设置补位。调低上限不打断在途任务，停止时取消补位。非 Ingest 任务独占执行；vault 写入安全由 `wiki/vault-mutex.ts` 串行保护。
- **租约 fencing**：`claim` 原子自增 `attempt_count` 作为执行 token；每 30s 心跳、完成、失败与重排均校验 `running + attempt_count`，迟到旧 worker 无法续租或覆盖新 attempt。采集、Research 取文与主题描述任务在发布事件、取消及写回时也校验执行轮次；`lease_expires_at <= now` 统一作为到期边界。
- **状态与事件原子性**：`transition.ts::recordTransition` 与 `cancelJobWithEvent` 在同一 SQLite 写事务内先迁移状态再写入对应 `job:*` 事件；CAS 未命中时静默退出，不发冲突事件。Research provenance 对账在事务提交后执行。描述写回在同一事务中调用 `completeJobWithEvent` 并返回 `COMPLETED_IN_TRANSACTION`，Worker 不重复完成。嵌套完成事件失败时回滚外层写回，独立任务保留原日志容错。
- **重试与终态**：`MAX_RETRIES = 2`，仅对可识别瞬时错误（及 `AI_RetryError` 的 `maxRetriesExceeded`）调用 `queue.requeue(jobId, attemptCount)` 保留原 job ID；`job_events` 按 SQLite `rowid` 顺序持久化，`Last-Event-Id` 续播不依赖时间戳或随机 UUID；`format=history` 按批每帧至多 100 条 `JobStreamEvent` 回放。
- **采集取消与继续** 取消时落 `failed` 和 `cancelled`，保留本次已保存的断点。普通重试不得解除取消。已登记提交的采集拒绝取消，避免已写入 Wiki 却显示已取消。显式继续在同一事务清理旧终态并追加 `job:retrying`，保留任务 ID 和领取次数。`runningJobs` 按 ID 与执行轮次分别计数，旧轮次退出不影响新轮次。
- **新增任务类型**：扩展 `src/lib/contracts.ts::Job['type']` → 在 `src/server/services/` 顶部 `registerHandler` → 在 `worker-entry.ts` side-effect import → 路由层入队。

## 成员清单

| 文件 | 职责 |
|------|------|
| `queue.ts` | 对 `db/repos/jobs-repo.ts` 的薄封装：`enqueue` / `claim` / `complete` / `fail` / `requeue` / `reclaimExpired` / `updateHeartbeat` / `writeForAttempt` / 原子去重与最新 lint 查询 |
| `worker.ts` | Worker 轮询、并发调度（`runningJobs` + `decideClaim`）、30s 心跳续租、瞬时错误重试、事件清扫与 Research provenance 终态/维护对账。确认输入失败的 `SourceInputError` 不匹配消息中的网络关键字或状态码。`IngestPageConflictError`、`InvalidIngestPlanError`、`PdfChunkVersionError`、`SourceChunkVersionError` 直接失败，不自动重试。正文冲突记录 `ingest-page-changed`，计划无效且需从头运行时记录 `ingest-invalid-plan`，PDF 旧进度不能对应本轮分块时记录 `ingest-pdf-changed`，其他来源记录 `ingest-source-changed` |
| `ingest-recovery.ts` | 轮询时非阻塞获取 vault 锁，不占采集名额，计入关停等待。先按 Git 提交标记恢复全库未决操作，避免共享来源混入临时页，再核对轮次和租约。Git 历史暂不可读时不判回滚、不重排，保留断点待下轮补查。已提交的按当前关联补写来源文件，由实际变更与计划还原结果和多源归属，只补成功终态。回滚后执行暂存的失败、取消或退避重试决定。进程直接中断且没有处置记录的任务可在回滚后重新领取 |
| `transition.ts` | `recordTransition` 与 `cancelJobWithEvent` 同事务提交状态和事件，保留独立日志容错和嵌套审批事务透传。`completeJobWithEvent` 仅在本轮成功后同事务清除内容断点，保留尚未同步来源文件的发布清单 |
| `events.ts` | `emit` 持久化写入 `job_events`；`createEventStream` 按统一读快照推送命名 SSE 事件或 `format=history` 批量历史与 `final` 终态 |
