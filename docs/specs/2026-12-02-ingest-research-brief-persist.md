# 采集页「研究主题」提示词暂存

- 日期：2026-12-02
- 分支：`feat/ingest-research-brief-persist`
- 相关代码：`src/app/(app)/_components/{use-research-brief-draft.ts,ingest-workbench.tsx}`、`src/components/health/research-brief-dialog.tsx`、`src/lib/research-brief-storage.ts`
- 前置 spec：[`2026-09-17-ingest-research-topic-entry.md`](./2026-09-17-ingest-research-topic-entry.md)、[`2026-09-07-research-brief-dialog.md`](./2026-09-07-research-brief-dialog.md)

## 目的

采集页「研究主题」Tab 点「开始采集」会弹出提示词弹窗并调模型生成一段提示词。这段提示词（以及用户在上面的修改）只存在组件内存里：关掉弹窗就没了，再点一次要重新等模型生成一份不一样的；生成途中关掉，已经发出的那次模型调用也白花。

改法：生成和修改过的提示词按主题暂存，关弹窗、切页面、刷新后都能取回；确认采集成功后清掉。

## 约束

### 已定的决策（盘问结论）

1. **保留范围：同标签页内**。用 sessionStorage，复用 `lib/research-brief-storage.ts` 既有的 `{ kind: 'topic' }` 键（按 Subject + 归一化主题）。不落库（沿用 2026-09-07 决策 7），不用 localStorage。
2. **同一主题再次打开直接显示暂存内容、不调模型**；弹窗新增「重新生成」按钮（仅采集页出现，Health 弹窗不变），点击后重新调模型，成功才覆盖当前文本与暂存，失败保留原文并提示。
3. **生成中关闭弹窗：请求继续跑完并静默暂存**，不重新弹窗。离开采集页后才回来的结果同样暂存。
4. **记住最近一个未提交的主题**（按 Subject）：回到采集页时「研究主题」输入框自动填回；确认采集成功后与提示词一并清掉。

### 技术约束

- **暂存写入时机**：生成成功且该主题当前没有非空暂存时写入（用户在生成期间手写的内容不被覆盖）；用户每次编辑即写，编辑成空白即清除；「重新生成」成功且弹窗仍属于这次请求时覆盖；重新生成途中关闭弹窗视为放弃，迟到的结果不写暂存（评审 I1）。
- **不暂存的东西**：生成失败、模型返回空串。下次打开同一主题会重新生成。
- **同一主题的在途生成去重**：模块级 `Map<存储键, Promise>`。生成中关闭再打开同一主题时接上已在途的那次请求，不发第二次；否则两次响应先后落地，界面显示的与暂存的可能不是同一份。
- **界面代数与暂存解耦**：`generationRef` 只决定「这次响应还要不要写回弹窗状态」，不再决定要不要暂存。
- **确认成功即清**：`POST /api/ingest` 成功后先清暂存的提示词与主题，再做「弹窗是否仍属于这次确认」的判断——job 已经入队，哪怕组件已卸载，下次回来也不该再看到这份草稿。
- **最近主题**：`open(topic)` 时写 `research-brief-topic:<subjectId>`；采集页挂载与切换 Subject 时，若输入框为空则读回。不自动切到「研究主题」Tab。
- **Subject 为空**（store 尚未 bootstrap）：键里用占位 `_`，与其他请求「不传 subjectId 由服务端按 cookie 解析」的做法并存。
- **弹窗 prop**：`ResearchBriefDialogProps` + `onRegenerate?: () => void`；不传则不渲染按钮。生成中 / 确认中禁用。
- **i18n**：+ `health.brief.regenerate`（「重新生成」/ "Regenerate"）。
- **契约不变**：`/api/research/brief`、`/api/ingest` 不动；Health 页的暂存行为不动。

## 成功标准

1. 输入主题 → 弹窗生成完成 → 关闭 → 同一主题再点「开始采集」：立即显示同一段提示词，没有新的 brief 请求。
2. 在弹窗里修改提示词 → 关闭 → 重开：显示修改后的版本。刷新页面后回到采集页：「研究主题」Tab 的输入框已填回主题，点「开始采集」取回提示词。
3. 生成途中关闭弹窗：弹窗不会自己重新弹出；请求完成后再用同一主题打开，直接显示结果、没有第二次 brief 请求。生成途中关闭后立刻重开：只有一次 brief 请求，完成后填入。
4. 点「重新生成」：显示生成中，成功后文本换成新的一份并覆盖暂存；失败时原文还在、显示失败提示。
5. 确认采集成功：暂存的提示词与主题都清掉；之后同一主题再打开会重新生成。确认失败：暂存保留。
6. Health 页弹窗没有「重新生成」按钮，行为与改动前一致。

### 不做

- 不落库、不跨浏览器重启保留。
- 不做草稿列表：换一个主题后，旧主题的暂存留在 sessionStorage 里（重新输入同一主题可取回），但界面上只记最近一个主题。
- Health 页弹窗不加「重新生成」。

### 验证

- `npx vitest run src/lib/__tests__/research-brief-storage.test.ts "src/app/(app)/_components/__tests__" src/components/health/__tests__ src/lib/i18n/__tests__`
- `npx vitest run`、`npx tsc --noEmit`、`npm run lint`

## 评审处置

干净上下文子代理基于 `main..HEAD` 的 diff 与本 spec 独立评审（2026-12-02）：无 Critical，1 Important，7 Minor。逐条对照代码库验证后处置如下：

| 档 | 发现 | 处置 |
|----|------|------|
| Important | I1 「重新生成」在途时关闭弹窗，迟到的结果仍无条件覆盖暂存：重开时弹窗显示旧文而暂存已是新文，重开后的修改也会被吞掉 | **已修**：重新生成的覆盖只在弹窗仍属于这次请求时执行，关闭即放弃；复现测试先红后绿（`regenerate 在途时关闭…`） |
| Minor | M1 确认成功无条件清「最近主题」：A 的确认在途时卸载重挂并打开 B，A 成功后会把 B 清掉 | **记录**，未改。触发要在确认请求的几百毫秒内切页回来并打开另一主题；后果只是 B 刷新后不填回，B 的提示词仍在。改法：清之前比对主题 |
| Minor | M2 确认请求用确认时刻的 subject，清暂存用打开时的 subject；弹窗开着时切 Subject 两者不一致 | **记录**，未改。确认用当前 subject 是既有行为；是否改为打开时的 subject 是产品决策，单独议 |
| Minor | M3 生成期间只输入空白：结果进了暂存但弹窗仍是空白，重开才出现 | **记录**，未改。改法：`current.brief.trim() ? current.brief : brief` |
| Minor | M4 `reset()`（继续采集）清空输入框后不填回未提交的主题，重新挂载才回来 | **记录**：spec 只要求挂载与切 Subject 时填回 |
| Minor | M5 切 Subject 时输入框非空不覆盖，旧 Subject 的主题会留在新 Subject 下 | **记录为已知取舍**：不覆盖用户可能正在输入的内容 |
| Minor | M6 测试缺口：工作台「重新生成」用例前后 mock 内容相同；无切 Subject 填回、无 Subject 为空（`_`）的用例 | **部分已补**：第二次 brief 改为不同内容并精确断言；其余两条未补 |
| Minor | M7 分支上版本号 0.150.0 → 0.153.0 | **无需处理**：提交钩子对每个 feat 提交自动升一位，属项目既有机制 |
