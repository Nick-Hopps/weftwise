# Plan：并入正文后删卡 + 例图转存 vault + 阅读位置补偿

对应 spec：`docs/specs/2026-09-04-explain-card-merge-cleanup.md`（决策 M1–M4）

任务按「可独立测试、可独立评审」拆分，逐个提交。

---

## T1 changeset 支持随页面更新写入 vault 资产

**做什么**：给 `planPageUpdate` / `executePageUpdate` / `updatePageInSubject` 加一个可选入参
`assets?: Array<{ filename: string; contentBase64: string }>`，在 plan 里展开成既有的
辅助资产 entry：

```
{ action: 'create', path: `assets/${subject.slug}/${filename}`, content: contentBase64,
  contentEncoding: 'base64', auxiliary: true, auxiliaryKind: 'asset', assetFor: slug }
```

路径拼装只在 plan 层做一次，调用方只给文件名（C5：不新增第二套命名规则）。
`finishPlan` 已按 `!entry.auxiliary` 过滤 affectedPages，`validateChangeset` 已有资产
路径/base64/8MiB 校验，都不用改。

**先写失败测试**（`src/server/wiki/__tests__/`）：
1. 带 assets 的 update 计划里含且仅含一条资产 entry，path/assetFor/encoding 正确；
2. 不传 assets 时 changeset 与今日逐字一致（回归护栏）；
3. 非法文件名（扩展名不在白名单）被 `validateChangeset` 拒绝，plan 抛错。

**评审点**：是否泄漏路径拼装到调用方；是否动了非资产路径的既有行为。

## T2 并入改为「转存例图 + 删卡」

**做什么**（`explain-card-service.ts` + `explain-cards-repo.ts`）：
- repo 加 `listAssets(cardId)`（现有 `getAsset` 只按资产 id 取单条）。
- 新增纯函数 `rewriteCardAssetImages(content, urlByAssetId)`：把
  `/api/card-assets/<id>` 重写成 `/api/assets/<subject>/<file>`；映射缺失的资产引用
  按今日 `stripCardAssetImages` 的规则剥掉（整行引用连行删、行内引用只删本体）。
  **原子切换**：`stripCardAssetImages` 被它取代后删除，测试同步迁移。
- `mergeExplainCardIntoPage`：
  1. 读卡 + 锚点重定位（不变）；
  2. 列资产 → 文件名 `card-<assetId>.<ext>`（ext 由 mediaType 经 `image-generate` 的
     `extensionForMediaType` 得出，白名单外的资产按缺失映射处理）；
  3. 重写正文引用 → 拼接插入（空行规整仍只做接缝，承 I-1）；
  4. `updatePageInSubject(subject, { slug, body, assets })`——正文与资产同一 changeset（C3）；
  5. 成功后 `cardsRepo.deleteCard(cardId)`（连带资产，repo 已有双保险删除），
     取代 `setStatus('merged') + setCollapsed(true)`。
- 状态机去 `merged`：`ExplainCardStatus` 去掉该值，`card-image-service` 的
  `card.status === 'merged'` 分支删除（卡片已被删除 → `!card` 分支覆盖），
  merge route 的 409 分支随之删除（卡片不存在即 404）。

**先写失败测试**（`services/__tests__/explain-card-service.test.ts`）：
1. 并入成功后 `getCard(id)` 为 null（卡片与资产都没了）；
2. 带例图的卡片并入后，写入的 body 里图片 URL 是 `/api/assets/<subject>/card-<id>.png`，
   且传给 `updatePageInSubject` 的 assets 含对应 base64；
3. `updatePageInSubject` 抛错（护栏/锚点失败）时卡片仍在、状态仍 `ready`（C6）；
4. 无资产的卡片行为与今日一致（纯文本插入，无 assets）。

**评审点**：资产文件名唯一性与白名单；失败路径不留半成品；忠实度护栏未被绕过。

## T3 阅读页：卡片消失 + 锚点滞留补偿

**做什么**（`wiki-reading-view.tsx` + 新纯函数模块）：
- 并入前记录锚点块元素（`[data-md-block-start="<start>"]`，start 取自卡片 anchor 重定位后
  的块）在滚动容器视口中的 `top`；
- `await mergeCard()` → `router.refresh()`；
- 用 `useLayoutEffect` 盯 `props.content` 变化，在新正文提交后按同一 `data-md-block-start`
  找回该块，把容器 `scrollTop` 补偿回记录的偏移（`behavior: 'auto'`，绕开全局
  `scroll-behavior: smooth`，否则补偿本身变成一次可见滑动）；
- 补偿只在「本次并入触发的那一次 content 变化」上生效（用 ref 存 pending 补偿请求，
  用后即清），不影响编辑、re-enrich 等其他刷新路径；
- 分屏与非分屏两种布局共用（滚动容器分别是 `articleRef` 与页面主滚动容器）。
- 偏移计算抽成纯函数 `computeScrollCorrection(prevTop, nextTop, scrollTop)` 便于单测。

**卡片 UI**：`explain-card.tsx` 删掉 merged 徽标与相关分支；并入确认文案改为明示
卡片会被删除（i18n 两语同步）。

**先写失败测试**：
1. `computeScrollCorrection` 纯函数单测（锚点在视口上方/内/下方三种情形）；
2. 组件测试：并入成功后卡片从列表消失（hook 层 mock），确认按钮文案为新文案。

**评审点**：补偿是否会误伤其他刷新路径；分屏布局是否取错滚动容器。

## T4 真实验收（浏览器 + 全量测试）

1. dev:all 起服务，在测试页造 3 张卡片（含一张带例图），分别把视口停在锚点上方 / 视口内 /
   下方并入，记录锚点块视口偏移差（成功标准 ≤ 8px）；
2. 带例图那张：并入后正文图片可打开、`data/vault/assets/<subject>/` 有文件、
   `git -C data/vault show --stat HEAD` 显示正文与资产在同一 commit；
3. 制造一次失败（改锚点使其失配）确认卡片存活、错误可见、vault 无残留资产；
4. `npm test` 全量；验证输出（命令 + 输出 + 退出码）回填进 spec 第七节。

## T5 合并前独立评审

按 CLAUDE.md：派干净上下文的子代理，只给 spec 与 commit 范围 diff 做评审；
Critical/Important 修完再合并，Minor 记进 spec。

---

## 已知取舍（实现期若偏离，回填到 spec 第七节）

- 例图在途（`card-image` job 未落地）时并入不等待，图丢弃——与今日一致。
- 追溯只靠 vault git 历史，不再有 DB 侧的并入记录。
- 补偿是「刷新后一次性纠正」，中间仍可能有一帧高度抽动；若实测仍可见，
  再考虑给正文容器加 `overflow-anchor` 或过渡遮罩（本轮不做）。
