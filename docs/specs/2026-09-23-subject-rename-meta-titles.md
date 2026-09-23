# Project 改名同步元页面标题

## 目的

改名（`PATCH /api/subjects/[id]` → `subjectsRepo.rename`）只改 DB 的 `name`，slug 不变，因此 vault 文件 `wiki/<slug>/index.md` / `log.md` 路径本就不变；但两篇元页面的 frontmatter `title`（导航树里显示的「文件名」）由 `meta-pages.ts` 渲染为 `${subjectName} — 索引` / `${subjectName} — 变更日志`，只在 ingest 收尾时重渲染。改名后旧名会一直挂到下次 ingest。

现场实例：`music-theory-guitar` 已改名「基础乐理」，两篇标题仍是 `music-theory-guitar — 索引` / `— 变更日志`，index 首句仍是 `music-theory-guitar 主题下所有页面的分组索引。`

## 目标不变量

> 改名请求返回后，该 project 的 index/log 元页面标题（及 index 首句）使用当前项目名；同步失败可见，不静默。

## 决策（Nick 2026-09-23 盘问结论）

- **D1 范围**：两篇 frontmatter `title` + index 正文首句（intro）。log 正文不含项目名，不动。
- **D2 执行位置**：PATCH 内同步走 Saga（`createChangeset` → `validateChangeset` → `applyChangeset`，自带 vault 锁、SQLite 重索引与 git commit），不新增 job 类型。
- **D3 重写方式**：按模板结构定点替换的纯函数，不整篇重渲染。
  - title 以已知后缀（`— 索引` / `— Index` / `— 变更日志` / `— Change Log`）结尾 → 换为「新名 + 原后缀」，保持页面原有模板语言；
  - index 正文中匹配 zh/en intro 模板的整行 → 换名，保持原语言；
  - 其余正文逐字节不动；frontmatter `updated` 刷新为当前时间（与所有写入一致），`created` 保留；
  - 不依赖旧名，故已漂移的存量也能被纠正；不符合模板的 title / 行原样跳过；两篇都无变化则零写入、零 commit。
- **D4 失败语义**：先改 DB 名（主意图），再尽力同步；同步抛错不回滚改名，响应仍 200，附 `metaPagesSynced: false` 并打 warn 日志。成功（含无需改动）为 `true`。
- **D5 触发条件**：请求体带 `name` 即检查（含值未变）——幂等；存量修复 = 在编辑弹窗保存一次，不另写脚本。只改 description / augmentationLevel 不触发，响应不带该字段。
- **D6 ingest 竞态**：`finalizeIngest` 渲染前从 DB 现读 subject 当前名，避免运行期间改名后被 job 启动时捕获的旧名盖回。剩余「读名→提交」窗口可忽略，撞上时再保存一次即可收敛。

## 约束

- 元页面仍受 `META_PAGE_SLUGS` 保护（用户/LLM 写入路径拒绝）；本同步是系统路径，直接调 Saga，不经 `page-write` 护栏。
- 同步前 `captureSubjectMutationEpoch`：subject 处于 reset/delete 维护时抛 `SubjectMutationUnavailableError` → 按 D4 记 `metaPagesSynced: false`。
- 前端编辑弹窗成功后额外 invalidate `['pages']`，导航树立即显示新标题。

## 成功标准

1. 纯函数单测：zh/en 两种模板的 title 与 intro 被换名；同名输入返回 null（零写入）；非模板 title 不动；非 intro 行（含页面条目）不动；漂移的存量（title 里是 slug）被纠正。
2. 路由集成测试：改名后 vault 两篇 title/intro 为新名、DB `pages.title` 同步、`metaPagesSynced: true`；同名再 PATCH 不产生写入；无元页面时 `true` 且不报错；同步失败时改名仍生效、`metaPagesSynced: false`；只改 description 不触发。
3. ingest 收尾用 DB 当前名（单测）。
4. `npm run typecheck` / `npm run lint` / `npx vitest run` 全绿。

## 实现偏差

- 路由测试的失败场景用真实的「subject 维护中」（`maintenance_state = 'resetting'`）触发，不 mock 服务模块：`vi.mock` + `importOriginal` 拿到的是首条用例的 DB 单例，`resetModules` 后串用例。
- 响应 `metaPagesSynced` 前端暂不展示（仅日志 + 字段），与 D4 一致。

## 验证记录（2026-09-23，分支 feat/subject-rename-meta-titles）

- 各任务先红后绿：T1 7 条（`is not a function`）、T2 4 条（模块不存在）、T3 4 条、T4 1 条（title 仍为旧名）、T5 1 条（未 invalidate `['pages']`）。
- 真实存量干跑：`data/vault/wiki/music-theory-guitar/{index,log}.md` 以「基础乐理」跑 `retitleMetaPage`，diff 仅 title / updated / intro 三行。
- `npx tsc --noEmit -p tsconfig.json` → exit 0。
- `npm run lint` → exit 0（唯一 warning 为既有的 `indexer.ts` 未用导入，非本次改动）。
- `npx vitest run` → 384 files / 3676 tests passed，exit 0。
