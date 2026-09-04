# Spec：深入解释卡片并入正文后的收尾（卡片残留 + 阅读位置跳变）

- 日期：2026-09-04
- 触发：Nick 报「深入解释卡片并入正文后，卡片还会残留且文章的位置会发生跳变」
- 关联：`docs/specs/2026-09-01-difficulty-anchored-comprehensibility.md`（D2/C1）、`docs/plans/2026-09-01-explain-cards-p2.md`（T5、D-P2-1/2）

---

## 一、现状与根因（本轮实测）

在 dev 实例（:3001）上造 4 张 `ready` 测试卡片逐张并入，用 Playwright 记录滚动容器状态，测后已还原正文与卡片。

### 症状一：卡片残留 —— 当前设计如此

`explain-card-service.ts` 的 `mergeExplainCardIntoPage` 在写完 vault 后执行
`setStatus('merged')` + `setCollapsed(true)`，卡片留在原地作为 38px 的「已并入正文」灰条
（plan P2 小决策：不删除，保留追溯）。两个后果：

1. 原段落与新并入的正文之间永远夹一条灰条；
2. `explain-card.tsx` 的标题栏折叠按钮没有按 `status` 屏蔽，merged 卡片一点即展开，
   与正文里刚并入的同一段文字**双份并排显示**（实测库中存量卡片 `3d8c1865…`
   就处于 `status='merged', collapsed=0`、657px 展开态）。

### 症状二：阅读位置跳变 —— 两次异步更新错峰 + 整篇 DOM 重建打掉滚动锚定

`wiki-reading-view.tsx` 的 `mergeCardAndRefresh` 会触发两个独立、先后到达的更新：

1. `mergeCard()` → `invalidateQueries(['explain-cards'])` → 卡片重取，从展开正文
   （实测约 1200px）塌成 38px；
2. `router.refresh()` → 整篇 RSC 重渲染，正文里插入等量文本。

两步实测相隔约 600ms，其间 `ExplainCardsLayer` 的 effect 还因 `body` 变化先删光全部
占位符再重建（有一帧 `cards: 0`）。整篇正文 DOM 被 React 全量替换，浏览器 scroll
anchoring 的锚点随之失效，只补偿了其中一小段。

实测（视口停在文章中部、并入视口上方的卡片）：滚动容器 `scrollTop` 9000 → 8827 → 7650，
视口顶部内容整个换了一处，肉眼即「文章往回跳了约 1350px」。

已排除主动滚动：`scrollTop` setter、`Element.prototype.scrollIntoView`、`scrollTo`、
`window.scrollTo` 全部打桩，并入全程**零调用**。纯高度错峰所致。

---

## 二、目的

并入正文之后，阅读页回到「正文即真源」的干净状态：卡片不留痕、阅读位置不动。

## 三、决策（2026-09-04 盘问，Nick 拍板）

| 编号 | 议题 | 结论 |
|------|------|------|
| M1 | 并入后卡片归宿 | **直接删除卡片**（连同 `explain_card_assets`）。内容已进 vault 真源、有 git 历史可追溯，无需第二份留存。`merged` 状态从此不再有写入方 |
| M2 | 位置跳变修法 | **锚点滞留补偿**：并入前记下锚点块元素在滚动容器中的视口偏移，删卡与 `router.refresh()` 都落地后把容器滚回同一偏移。不改数据流，改动局限在阅读页 |
| M3 | 卡片例图 | **并入时转存进 vault**（推翻 D-P2-2 的「剥离例图引用」）：例图随同一 changeset 写成 `assets/<subject>/<file>`，卡片正文里的 `/api/card-assets/<id>` 重写为 `/api/assets/<subject>/<file>`，随正文一并进真源 |
| M4 | 存量 merged 卡片 | **已于 2026-09-04 删除**（库里两条，均无例图资产，正文早已并入，删除无损失） |

## 四、约束

- C1（承自原 spec）canonical 页面是唯一真源。并入即终态：卡片不再以任何形态与正文双活。
- C2 并入仍是覆盖式正文写入，保留卡片上的 armed 两步确认；确认文案需让读者知道卡片会被删除。
- C3 例图转存与正文更新必须在**同一 changeset**（Saga 原子）：要么正文与图一起进 vault，
  要么整体失败、卡片原样保留可重试。绝不出现「正文引用了不存在的资产」。
- C4 忠实度护栏（`FIDELITY_PROFILES.fix`）与既有 `updatePageInSubject` 语义不得因扩展
  asset 入口而放松；空行规整仍只做插入接缝（承 I-1）。
- C5 例图 media type 沿用 `image-generate` 的白名单（png/jpg/webp），资产落点与 image-insert
  同规则（`assets/<subject>/<filename>`），不新增第二套命名。
- C6 并入失败（锚点陈旧 422、护栏拒绝等）时卡片必须原样存活并可见错误——不得「删了卡又没写成」。

## 五、成功标准

1. 并入成功后，阅读页上该卡片**完全消失**，正文里出现并入内容；刷新页面后仍然如此（DB 无该行）。
2. 并入前后，滚动容器内锚点块在视口中的位置差 ≤ 8px（人眼不可察）；无论锚点在视口上方、
   视口内还是下方。
3. 卡片带例图时，并入后正文里的图片指向 `/api/assets/<subject>/<file>` 且可正常打开；
   vault 里存在该资产文件，与正文更新同属一个 git commit。
4. 并入失败时卡片仍在、错误在卡片内可见，vault 无残留资产文件（changeset 未 apply）。
5. `card-image` job 在卡片被并入删除后安全跳过（现有 `!card` 分支已覆盖，回归不破）。

## 六、非目标

- 不改并入的触发方式（仍是卡片上的 armed 两步确认，不走 PendingAction，承 D-P2-1）。
- 不做「并入历史」视图：追溯靠 vault git 历史，不靠 DB 里的死卡片。
- 不改并入内容的插入位置（仍在锚点块之后）与生成/编辑链路。
- 例图在途（`card-image` job 未落地）时并入不做等待，图丢弃——与今日行为一致，
  接受这一已知取舍。

## 七、验证记录

### 自动化

`npx vitest run` → `Test Files 354 passed (354) / Tests 3201 passed (3201)`，退出码 0（评审修复后复跑）；
`npx tsc --noEmit` 无输出，退出码 0。

### 真实浏览器验收（本分支 dev server :3002，数据指向主仓 vault/DB）

在 `linear-algebra-overview` 造 4 张 ready 卡片（其中 B 带一张 1×1 PNG 例图），
逐张点「并入正文 → 并入并删卡」，用 Playwright 量锚点块相对滚动容器视口的偏移：

| 用例 | 锚点相对视口 | 并入前偏移 | 并入后偏移 | 位移 | 卡片 |
|------|--------------|-----------|-----------|------|------|
| A 无图 | 视口上方（scrollTop 9000） | −8556 | −8556 | **0px** | 消失 |
| B 带例图 | 视口内 | 228 | 228 | **0px** | 消失 |
| C 无图 | 视口下方 | 870 | 870 | **0px** | 消失 |

（成功标准 ≤8px。）

**变异验证**：把 `captureCardAnchor(id)` 改成 `null`（补偿失效）后重跑用例 A，
锚点偏移 −8556 → −7000、`scrollTop` 9000 → 7445，即**跳走 1556px**——与修复前的
故障现象一致；恢复代码后回到 0px。

**例图转存**：并入后正文图片为 `/api/assets/linear-algebra/card-<assetId>.png`，
浏览器加载成功（`naturalWidth=1`、`complete=true`）；vault 落盘
`assets/linear-algebra/card-9a3d0374….png`；operations 表最后一条 changeset 恰好两条
entry（页面 update + 资产 create/base64/assetFor），preHead `2f9cbcd…` → postHead `40ee99e…`，
即**同一 commit**。

**失败路径**：把卡片锚点改成页面里不存在的段落后 `POST /api/explain-cards/<id>/merge`
→ HTTP 422 `Selected Markdown block can no longer be resolved to one unique location.`，
卡片仍在且 `status='ready'`，`explain_card_assets` 保留，vault 资产目录条目数不变（7 → 7）。

**验收后已还原**：正文写回并入前备份（`grep -c 测试卡片` = 0，与备份仅差 frontmatter
`updated` 时间戳），测试卡片与例图资产全删（`explain_cards` / `explain_card_assets` 均为 0 行），
vault 无 `card-*.png` 残留，临时脚本已删。

### 独立评审处置（2026-09-04，干净上下文子代理，只给 spec + `main...HEAD` diff）

无 Critical。两条 Important 已修，Minor 择要修、其余记录如下。

**已修 Important**

- I-1 同一锚点块挂多张卡片时补偿静默失效：卡片层逐张 `insertAdjacentElement('afterend')`，
  占位符相邻堆叠且**逆序**，先建的那张前面是另一张的占位符而非块，`previousElementSibling`
  取不到 `data-md-block-start` → 直接跳过补偿、跳变原样复发。改为沿前兄弟找到第一个块元素；
  未锚定卡片（页尾降级区）无块可参照，明确不补偿。
  真实复现与验收：同块两卡，先建的那张占位符前确为另一占位符（`prevHasBlockStart: false`），
  修复后并入位移 **0px**（锚点视口偏移 −8556 → −8556）。
- I-2 未被并入正文引用的例图也会写进 vault：读者常把自动追加的图片行删掉，无条件转存
  会在 `assets/<subject>/` 留下永远无人引用、也没有清理路径的资产。改为先改写引用、
  再按「最终正文是否包含该 URL」过滤要写盘的资产；新增两条单测覆盖。

**已修 Minor**

- M3 capture/restore 的 DOM 查询收进 `articleRef` 作用域（评审说分屏 Sources 面板同样吐
  块 offset —— 核对后**不成立**，`SourcesPane` 的 `renderMarkdown` 不开 `selectionBlocks`、
  不产生该属性；但收作用域本身是对的，顺手做掉）。
- M4 补偿窗口 5s → 2s 且限 2 次：例图轮询正好每 5s invalidate 一次卡片列表，
  原窗口会让读者并入后主动滚走时被无关刷新拽回原位。
- M6 media type 白名单去重：导出 `image-generate` 的 `IMAGE_MEDIA_TYPES` /
  `extensionForMediaType` 并复用，不再自持第二份表（C5 落到白名单层）。
- M7 补一条走真 `validateChangeset` 的非法扩展名（`.svg`）拒绝用例。
- M8/M9 陈旧注释（repo/PATCH 路由）与并入路由的无用 import 清理；三处模块 CLAUDE.md 补变更行。
- M11 补 plan T3 承诺的组件测试（确认文案明示删卡、armed 两步、失败时错误可见且卡片留存）。

**记录不修**

- M5 并入的幂等闸门随 `merged` 一起消失：写盘成功与 `deleteCard` 之间若进程中断，
  卡片仍是 `ready`，重试会二次插入同一段文本。窗口是两条相邻同步语句，且并入需要人点两次
  确认，代价与补一套幂等键不成比例——接受，记为已知取舍。
- M10 遗留 `status='merged'` 行没有自动清理（`toCard` 是裸 `as` 转换）。本轮 M4 只对主库
  执行过一次性删除；未经清理的 DB 副本会渲染出无操作按钮的僵尸卡片。
- M12 「回滚的回滚」（redo）对含资产的操作会被新抛错挡住——inverse 条目里资产在其 preHead
  处存在，而文本读取还原不了二进制。相比改造前（整次回滚被拒）不是回归，且报错更清楚；
  彻底解决要从原 operation 的 changeset 取回 base64，不在本轮范围。

### 实现期偏差与新发现

- **D-1（新增修复）**：`wiki/revert.ts::buildRevertEntries` 只带走 `auxiliary: true`、丢掉
  `auxiliaryKind`/`assetFor`，含资产的操作在 History 撤回时被校验判成非法 source sidecar，
  整次回滚 422。属**既有缺陷**（image-insert 的操作同款），但并入带例图的卡片会稳定触发，
  故随本轮一并修掉：回滚条目保留 auxiliary 种类；资产在 preHead 已存在时明确抛错
  （文本读取还原不了二进制，资产文件名按资产 id 生成、从不原地改写）。
- **Minor（记录不修）**：`services/history-tools.ts::affectedPages` 用 `parseWikiPath` 解析
  全部 entry，非 wiki 路径会被解析成伪页面（`assets/general/card-1.png` →
  slug `general/card-1.png`，source sidecar 同理），History 列表与撤回响应里会多出这类条目。
  纯展示层问题，与 ingest 的 sidecar 一样是既有行为，不在本轮范围。
- **Minor（记录不修）**：`merged` 状态值已从 `ExplainCardStatus` 移除，DB 侧 `status` 列
  仍是自由文本；本轮执行前库里两条存量 merged 卡片已删（M4），此后无写入方。
