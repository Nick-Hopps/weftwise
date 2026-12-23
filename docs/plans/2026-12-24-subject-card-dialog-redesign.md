# 主题卡片与主题设置弹窗重设计 · 实施计划

1. **文案与外观控件**：补充 `zh-CN` / `en` 的弹窗副标题、分段标题、slug 锁定提示、删除说明与导出标题；重写 `AppearancePicker` 为图标网格（8 列）+ 色点环，去掉徽标预览，保留既有可访问名称与 `aria-pressed`。
2. **主题卡片**：更新 `subjects/page.tsx` 的 `SubjectCard` 为封面区 + 内容区结构（水印、图标块、slug、当前胶囊、统计 + 增强级别胶囊），省略号按钮移出打开按钮；重写 `workspace-tools.css` 主题卡片样式与列表视图；更新 `motion.css` 选择器与当前态 hover 不覆盖阴影。
3. **主题设置弹窗**：`subject-dialog.tsx` 改为单栏 540px；头部徽标绑定当前草稿外观并实时更新；三段表单 + 编辑模式管理段（导出、删除各一行）；固定底部按钮与错误提示；保留全部既有提交、删除、焦点与动效逻辑。
4. **测试与验证**：扩展 `subjects-page.test.tsx` 与 `subject-dialog-rename.test.tsx`，覆盖当前胶囊、列表标记、无预览卡、头部徽标实时切换；运行相关 Vitest、`tsc --noEmit`、`npm run lint`、`git diff --check`，并复核 diff。
5. **文档**：更新 `src/components/AGENTS.md` 的主题卡片/弹窗说明与 `CHANGELOG.md`；在 spec 末尾回填验证记录。
