# 暖纸阅读工作台重设计 · 实施计划

1. **全站令牌与基础样式**：更新 `src/app/globals.css` 中 base neutral、语义 surface/border/fg、paper 相关令牌；新增纸张纹理、印章、便签、胶带、折角、叠页所需的 light/dark 令牌；检查 `workspace-settings.css` 主题样张等硬编码冷色；确认 tailwind 映射无需新增键。
2. **统一图标按钮与顶栏**：调整 `header.tsx` 模式切换容器与激活态、目录开关与动作槽样式，保持 aria/快捷键/事件不变；核对 `IconButton` 与 `PageActions` 激活态一致；AI 按钮改为平涂强调色。
3. **阅读纸面与文章头部**：重写 `.wiki-reading-container/.wiki-reading-body/.wiki-article` 相关 CSS（纸宽、内距、叠层、折角、丝带、纸纹）；调整 `frontmatter-display.tsx` 标题、标签、日期印章、时长与元信息排版；确认 `PageActions` 来源入口与移动端换行；更新 `reading-connections.tsx` 为回形针便签（保留全部链接与语义）。
4. **正文元素**：在 globals.css 覆盖 `wiki-prose` 的 H2 荧光笔底纹、行内代码纸片、表格线条化与虚线行、KaTeX 公式便签卡与胶带、段间距；处理 `page-renderer.tsx` 中与 Tailwind 工具类冲突的样式，确保高亮几何、选区与公式复制按钮定位不变。
5. **侧栏、目录与阅读进度**：调整 `sidebar.tsx`、`sidebar-article.tsx`、`article-toc.tsx`、`reading-progress.tsx` 的选中态、序号、层级与灰阶，沿用暖色令牌；处理 `context-panel.tsx` 标签页在暖色下的样式。
6. **深色模式与全站走查**：补齐 `.dark` 变量；检查 hero/graph/mermaid/设置样张/文档预览等对纸面与中性色的引用，修正明显冷色残留。
7. **测试与验证**：补充/更新相关测试断言；运行相关 Vitest、`npx tsc --noEmit`、改动文件 ESLint、`git diff --check`；在浏览器中以 1440/1728/窄屏及浅/深色实机核查阅读页与主要工作台页面。
