# Spec：页面自报 subject——客户端 store 跟随服务端实际渲染的页面

日期：2026-09-03　状态：已获批（盘问结论）

## 背景与根因

前置修复（`5dc337b8`，`SubjectsBootstrap` 不再被旧页 `?s=` 拉回）之后，切换 subject 仍会撞到「找不到页面——X 不在 A 中，但存在于 B」这块服务端渲染的提示页。干净浏览器复现路径：

1. 通过侧栏进入游戏页 `/wiki/3d-game-development`（侧栏链接不带 `?s=`）。
2. 打开线代页深链接 `/wiki/linear-algebra-overview?s=linear-algebra`，store / cookie 正确变为线代。
3. 按 Back 回到第 1 步 URL。服务端按 cookie（线代）去找 `3d-game-development` → 提示页。此时 store 与侧栏是线代，正文是游戏页 URL。
4. 在此状态切换 subject：`useSwitchSubject` 用 **store 里的** subject 给当前路径记账（`rememberPage(currentSubjectId, pathname)`），把游戏页路径记到线代名下。下次切回线代恢复记忆页拼出 `/wiki/3d-game-development?s=linear-algebra` → 同一块提示页。用户截图正是反向的这一形态（游戏名下记了线代页）。`lastPageBySubject` 持久化在 localStorage，旧 bug 时期污染的条目修复后不会自愈。

根因：客户端 store 靠 **URL 的 `?s=`** 推断当前页属于哪个 subject，而绝大多数 URL 没有这个参数，服务端只能按 cookie 兜底；cookie 跟着「最后一次切换」走，历史里所有不带 `?s=` 的 URL 在切换后都会失效。页面真正属于谁只有渲染它的服务端知道，但它从未告诉客户端。

## 目的

「当前 subject」以服务端**实际渲染的页面**为事实源；客户端 store、cookie、侧栏、记忆页全部跟随它，而不是反过来用 store 去猜页面属于谁。

## 决策（盘问结论）

1. **不带 `?s=` 的 `/wiki/<slug>` 在 cookie subject 里找不到、但恰好只有一个其他 subject 有这一页时：直接渲染那一页**，并让 store 同步到它所属 subject（否决：保持严格按 cookie + 给全站链接补 `?s=`——改动面大且仍靠客户端自律）。语义从「当前 subject 的 foo」变为「当前 subject 优先，否则唯一的 foo」。多 subject 同名（目前只有 `index` / `log` 元页面）仍显示「位于另一个主题」提示，不猜。
2. **记忆页在到达时记，不在离开时记**：页面自报 subject 的同步组件顺手记下「该 subject → 本页路径」。`useSwitchSubject` 里离开时从 store 推断的记账逻辑删除（否决：保留离开时记账、只换 key 来源——多一个瞬态字段和一处需保持一致的地方）。
3. 常规判断（未另问）：
   - 回退到唯一其他 subject 时**不改写 URL**（不 redirect 补 `?s=`）；store 同步后 cookie 随之更新，后续无 `?s=` 链接自然正确。
   - store 迁移 v6 → v7 **清空 `lastPageBySubject`**，一次性丢掉已污染条目。
   - 同步组件只挂在**阅读页**（`/wiki/[...slug]` 正常渲染分支）与**来源页**（`/sources/[id]`，其 subject 本就由 source 决定）；`WikiPageElsewhere`（多 subject 同名的歧义提示）不同步、不记账；编辑页是客户端页面不挂，顺带修正「`/wiki/edit/*` 会被当记忆页恢复」的既有边缘。
   - `SubjectsBootstrap` 的 `?s=` 推断保留，只对非页面路由（dashboard / tags 等无自报能力的路由）继续起作用；页面路由上两者结论一致（页面按 `?s=` 渲染），不冲突。

## 约束

- 服务端与客户端各自单一职责：服务端决定「渲染哪个 subject 的页」；客户端**只跟随**，不得再从 URL 或 store 反推页面归属。
- `setCurrentSubject` 仍是 store + cookie 的唯一写入口；同步组件通过它写入，且**与当前值相同时不写**（避免每次渲染抖 cookie）。
- `rememberPage` 只在同步组件里调用；key 是页面自报的 subject id，value 是 `window.location.pathname`（不含 query，与现状一致）。
- 回退到唯一其他 subject 的判定只在 `?s=` **缺失或无效**时发生；`?s=` 显式指定的 subject 里找不到页 → 维持现状（alias 重定向 / 提示页 / 404），不越权猜。
- `permanentRedirect`（alias）分支顺序不变：先在 cookie subject 内查 alias，再考虑跨 subject 唯一命中。
- 不新增 API；不改 DB。
- **同步组件只在页面到达时跑一次**（effect 依赖仅页面自报的 id/slug，store 当前值 `getState()` 即时读，不订阅）。`useSwitchSubject` 先写 store 再 `router.push`，旧页在 RSC 往返期间仍挂载；若它因 store 变化重跑，会用旧页自报值把刚切的 store/cookie 改回来，目标 subject 无记忆页时落到不挂组件的 dashboard 后再无人纠正。与 `SubjectsBootstrap` 的 `lastAppliedUrlSlug` 是同一类窗口（评审 C1 补入）。

## 成功标准

1. 复现路径第 3 步：Back 回到 `/wiki/3d-game-development` 直接显示游戏页，侧栏切到游戏开发技术，cookie 变为 `game-development`（真实浏览器验证 + 单测锁定服务端回退判定）。
2. 复现路径第 4 步不再产生污染：任意时刻 `lastPageBySubject[X]` 的路径都是 X 内真实存在的页（单测：同步组件按自报 subject 记账；`useSwitchSubject` 不再调用 `rememberPage`）。
3. 切换器往返（A→B→A）在 B 有记忆页 / 无记忆页两种情况下均落到正确页面，不出现提示页（真实浏览器验证）。
4. `index` / `log` 这类多 subject 同名页在 cookie subject 缺失时仍显示提示页，不误猜（单测）。
5. 旧 localStorage（v6）升级后 `lastPageBySubject` 为空（单测）。
6. 全量 vitest / tsc / lint 通过。

## 非目标

- 给全站站内链接统一补 `?s=`（决策 1 已使其不再必要）。
- Back 回到**多 subject 同名**页且 cookie 已变的情形（仍显示提示页，属可接受的歧义）；`?s=` 无效 + 多 subject 同名（如 `/wiki/index?s=typo`）同理，既不回退也不同步。
- `/sources/<id>` 的 source 被删后，该条记忆页仍会恢复到「来源不存在」页（不挂同步组件，store 不更新）；既有边缘，非本次回归。

## 评审处置

独立评审（commit 范围 main..HEAD）结论「需修复后合并」，处置：

- **C1（Critical，已修）**：`PageSubjectSync` 订阅 store 导致切换在途被旧页拉回，B 无记忆页时切换失效。改为只在到达时跑一次；`page-subject-sync.test.tsx` 补回归用例（修前必红）。
- **I1（已处理）**：分支落后 main 两个提交，已 rebase。
- **I2（已修）**：`locatePage` 组合逻辑抽到 `server/wiki/locate-page.ts` 注入 repo，补 7 个用例（唯一命中回退 / 显式 `?s=` 不越权 / 多命中提示 / alias 优先 / 404 / 拥有者已删）。
- **M1（已修）**：`migratePersisted` 删除永不执行的 `version >= 7` 分支及对应用例。
- **M5（已修）**：三份 jsdom 测试共用 `src/test/local-storage-shim.ts`。
- **M7（已修）**：`server/wiki/CLAUDE.md` 登记新文件；components 文档补守卫说明。
- **M2 / M3**：记入上方非目标。
- **M4（记录）**：alias 分支的 `generateMetadata` 现返回 notFound 标题，但该分支同时 `permanentRedirect`，无用户可见影响。
