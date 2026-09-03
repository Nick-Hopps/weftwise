# Plan：页面自报 subject（对应 spec 同名文件）

开发在 worktree `fix/page-declared-subject` 进行；每任务一个独立 commit，可独立测试、独立评审、单点 revert。按「并存加新 → 原子切换 → 删旧」推进：T1–T2 加新机制，T3 切换记账来源并删旧，T4 服务端回退，T5 清理与验证。

## 任务拆分

### T1　纯决策函数 + 失败测试（新文件 `src/lib/subject-follow.ts`）

- `decidePageSubjectSync({ page: {id, slug}, current: {id, slug} })` → `{ setSubject: {id,slug} | null }`：与当前相同返回 null（不抖 cookie）。
- `rememberablePathFor(pathname)`：复用 `subject-nav.isRememberablePath`，并显式排除 `/wiki/edit/` 前缀。
- 先写失败测试：相同 no-op / 不同则同步 / edit 路径不记账 / 阅读页与来源页记账。

### T2　同步组件 `<PageSubjectSync subject={{id,slug}} />`（新文件 `src/components/subjects/page-subject-sync.tsx`）

- 客户端组件，无 UI。`useEffect`：按 T1 决策调用 `setCurrentSubject`；随后 `rememberPage(subject.id, location.pathname)`（受 T1 的路径判定门控）。
- 挂到 `app/(app)/wiki/[...slug]/page.tsx` 的正常渲染分支（`WikiPageElsewhere` 分支**不挂**）与 `app/(app)/sources/[id]/page.tsx`。
- 组件测试（jsdom + testing-library，沿用 `subjects-bootstrap.test.tsx` 的 localStorage 垫片）：挂载后 store / cookie 跟随；相同不重复写；记忆页按自报 subject 记账。

### T3　记账来源原子切换：`useSwitchSubject` 删除离开时记账

- 删除 `rememberPage(currentSubjectId, fromPath)` 与相关 import；恢复目标页的逻辑不变。
- 测试：`useSwitchSubject` 切换不再写 `lastPageBySubject`（现有无该 hook 测试，补一个最小 hook 测试或以 store 断言替代）。

### T4　服务端唯一命中回退（`app/(app)/wiki/[...slug]/page.tsx`）

- 抽纯函数 `resolvePageSubjectFallback({ activeSubject, hasExplicitS, candidates })`（新文件 `src/server/wiki/page-subject-fallback.ts`）：`?s=` 未显式生效 且 `elsewhere.length === 1` → 返回该 subject；否则 null。先写失败测试：唯一命中回退 / 多命中不回退 / 显式 `?s=` 不回退。
- 页面分支：`page` 缺失 → alias 重定向（现状）→ 回退判定命中则以该 subject 重新取 `page` / `doc` / 反链等并正常渲染（同时挂 T2 组件）→ 否则提示页 / 404（现状）。`generateMetadata` 同步走同一判定。

### T5　store 迁移 v7 + 文档 + 真实验证

- `ui-store` version 6 → 7：`lastPageBySubject` 清空；补迁移单测。
- 文档：`src/components/CLAUDE.md`（providers / 新组件）、`src/app/CLAUDE.md`（wiki 页语义变化）、`src/hooks` 相关说明、`src/lib/CLAUDE.md`。
- 真实浏览器验证（dev :3001，Playwright）：spec 成功标准 1、3；留下 URL / h1 / cookie / store 取证。
- 全量 `npx vitest run`、`tsc --noEmit`、`next lint`。

## 合并

`--no-ff` merge 到 main；合并前派干净上下文子代理按 commit 范围评审（只给 spec + diff）；合并后在合并结果上重跑全量验证。
