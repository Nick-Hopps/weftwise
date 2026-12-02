# 采集页「研究主题」提示词暂存 —— 实施计划

spec：[`docs/specs/2026-12-02-ingest-research-brief-persist.md`](../specs/2026-12-02-ingest-research-brief-persist.md)

每个任务先写失败测试再写实现，可独立评审。

1. **存储：最近主题的读 / 写 / 清**（`lib/research-brief-storage.ts`）
   - 新增 `readPendingTopic` / `writePendingTopic` / `clearPendingTopic`，键 `research-brief-topic:<subjectId>`，同样全程 try/catch。
   - 测试：`lib/__tests__/research-brief-storage.test.ts`。
2. **hook：暂存、在途去重、重新生成**（`use-research-brief-draft.ts`）
   - `open` 命中暂存不发请求；生成结果与界面代数解耦后暂存；`setBrief` 即写；`confirm` 成功即清；新增 `regenerate`。
   - 测试：`use-research-brief-draft.test.tsx`。其中「close 后到的响应不复活弹窗」保留，补「但会暂存」。
3. **弹窗：`onRegenerate` 按钮 + i18n**（`research-brief-dialog.tsx`、`messages/{zh-CN,en}.ts`）
   - 测试：`research-brief-dialog.test.ts`（不传不渲染；生成中禁用）。
4. **采集页接线：传 `onRegenerate`、填回最近主题**（`ingest-workbench.tsx`）
   - 测试：`ingest-workbench-research.test.tsx`。
5. **文档**：`src/app/CLAUDE.md`、`src/components/CLAUDE.md`、`CHANGELOG.md`。
