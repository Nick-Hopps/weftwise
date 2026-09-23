# Project 改名同步元页面标题 — 实施计划

spec：`docs/specs/2026-09-23-subject-rename-meta-titles.md`

每个任务先写失败测试，再写实现；每个任务对应一个提交。

## T1 纯函数 `retitleMetaPage`（`src/server/wiki/meta-pages.ts`）

- 签名：`retitleMetaPage(kind: 'index' | 'log', markdown, subjectName, now) → string | null`（null = 无需改动）。
- title：按 zh/en 的 `titleSuffix` 识别后缀 → `${name} ${suffix}`；index 正文按 zh/en intro 模板整行识别 → 换名。
- 有变化时 `serializeFrontmatter({ ...data, title, updated: now }, body)`。
- 测试：`src/server/wiki/__tests__/meta-pages.test.ts` 追加 zh/en 换名、同名返回 null、非模板 title 不动、页面条目行不动、漂移存量纠正、log 只换 title。

## T2 服务 `syncSubjectMetaTitles`（`src/server/services/subject-meta-sync.ts`）

- `captureSubjectMutationEpoch` → `readPageRawInSubject` 读 index/log → `retitleMetaPage` → 有改动则 `createChangeset` + `validateChangeset` + `applyChangeset`；返回改动的 slug 列表。
- 测试走真实临时 DB + vault（参照 `delete-route.test.ts` 的 env 切换 + mock git）。

## T3 路由接线（`src/app/api/subjects/[id]/route.ts`）

- 带 `name` 时，rename 后 `try { await syncSubjectMetaTitles(subject) } catch → warn`，响应附 `metaPagesSynced`。
- 测试 `src/app/api/subjects/[id]/__tests__/patch-route.test.ts`：成功同步、同名幂等零写入、无元页面、同步失败改名仍生效、只改 description 不触发。

## T4 ingest 收尾现读名（`src/server/services/ingest-service.ts`）

- `finalizeIngest` 渲染前 `subjectsRepo.getById(ctx.subject.id)?.name ?? args.subjectName`。
- 测试：`ingest-service.test.ts` 在 pipeline 运行期间改 mock 名，断言 index/log title 用新名。

## T5 前端 + 文档

- `subject-dialog.tsx` patch 成功后 invalidate `['pages']`。
- 文档同步：`src/server/wiki/CLAUDE.md`、`src/server/services/CLAUDE.md` 模块表与变更记录，`CHANGELOG.md` 一行，spec 回填验证记录。
