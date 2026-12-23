# 主题卡片与主题设置弹窗重设计

## 目的

主题书架里当前主题缺少清晰、好看的识别度，主题卡片信息层次平；主题设置弹窗是单列长表单，缺少分组和即时的外观反馈。按确认的可交互设计稿重做卡片与弹窗，不改变任何主题数据、接口与权限行为。

## 范围与约束

- 只改展示层：`subjects` 页面卡片、主题弹窗、外观选择控件、相关 CSS 与 i18n 文案。不改 API、store 状态、删除/导出/保存的提交口径与缓存刷新逻辑。
- 保留既有行为：点卡片切换主题并跳转首页；点省略号编辑；弹窗焦点栈、Esc/遮罩关闭、退场动效、快速重开重置表单、删除二次确认、创建后自动切换、改名后刷新页面缓存；书架/列表视图偏好持久化。
- 主题卡片改为「封面区 + 内容区」：
  - 封面：浅主题色渐变 + 大号图标水印 + 图标块 + slug；当前主题整块换成深色主题色渐变，显示白底「✓ 当前」胶囊，卡片上浮并带主题色投影，不使用描边或左侧色条。
  - 内容区：标题、两行描述、细分隔线后的页面数/来源数（带图标）与右侧增强级别胶囊。
  - 列表视图封面缩为左侧色块，当前标记移到标题旁。
  - 无描述的来源计数缺失时保留既有条件渲染。
- 主题设置弹窗改为单栏（约 540px），去掉右侧预览卡：分「基本信息 / 主题外观 / 内容增强 / 管理与危险操作」四段，段间细线分隔；编辑模式才有管理段，导出与删除各占一行，删除需二次确认；新建模式保留 slug 实时预览与自定义 slug。
- 外观选择不再是「徽标预览 + 图标 + 颜色」混排，改为分段标签（图标 8 列网格、颜色 6 个色点带选中外环）；图标与颜色选择实时更新弹窗头部徽标。可访问名称保持 `subjects.icon.*` / `subjects.color.*`，`aria-pressed` 语义不变。
- 深色模式跟随现有 CSS 变量；不新增硬编码浅色假设。
- 同步 `zh-CN` / `en` 文案、相关模块 `AGENTS.md` 与 `CHANGELOG.md`。

## 验收

- 书架默认视图：有且仅有一张当前卡片带深色封面、当前胶囊与 `aria-current="true"`；切换后高亮与胶囊随之移动。
- 列表视图：封面变左侧色块，当前标记显示在标题旁；窄屏不溢出。
- 弹窗：单栏、无预览卡；输入名称/描述、切换图标/颜色/增强级别时头部徽标实时变化；保存后卡片与列表同步更新；新建主题含 slug 自动生成与自定义；删除二次确认；导出触发下载地址；Esc/遮罩关闭不保存。
- 现有 `subjects-page`、`subject-dialog-rename`、`workspace-dialogs`、`motion-review` 测试全部通过；新增断言覆盖当前胶囊、列表标记、头部徽标实时预览与单栏结构。
- `tsc --noEmit`、`npm run lint` 与相关 Vitest 通过。

## 实现与验证记录（2026-12-24）

- 按确认的交互稿实现：卡片改为封面区 + 内容区，当前态为深色主题封面 + 白底「当前」胶囊 + 上浮与主题色投影；列表视图封面缩为左侧色块、当前标记移到标题旁；旧描边与左侧色条样式移除。弹窗改为 540px 单栏四段，去掉预览卡，头部徽标跟随草稿图标/颜色实时更新，编辑模式管理区含导出与删除两行。
- 保留既有提交、删除二次确认、导出下载、焦点栈、Esc/遮罩关闭、退场动效、快速重开重置表单与缓存刷新逻辑；`AppearancePicker` 保留 `subjects.icon.*` / `subjects.color.*` 可访问名称与 `aria-pressed`。
- 测试：`npx vitest run 'src/app/(app)/subjects' src/components/subjects src/components/layout src/lib/i18n` 共 22 个文件、196 项通过（含新增卡片当前态与切换后高亮移动、列表视图标记切换、弹窗单栏结构、头部徽标实时更新锚定断言，以及删除二次确认、导出触发下载、新建 slug 自动与自定义覆盖）。`npx tsc --noEmit`、`git diff --check` 通过；`ESLINT_USE_FLAT_CONFIG=false npx eslint <改动文件>` 无错误警告（`next lint` 在当前 ESLint 9 下不可用）。
- 在运行中的开发服务器上用 Chromium 实机核查：默认书架与列表视图、当前主题卡片、主题设置弹窗顶部与底部管理区；切换图标与颜色时头部徽标实时变为所选图标/颜色；未改动真实主题数据（关闭弹窗未保存）。

## 独立评审处置（2026-12-24）

初评结论「需修正后再评」，逐条核实并处理如下：

| 级别 | 问题 | 核实与处理 |
| --- | --- | --- |
| Important | 深色模式 `.subject-level` 文字对比度 3.70–4.15，低于 4.5 | 确认。新增 `.dark .subject-level`，用 `color-mix(in srgb, var(--subject-art), white 39%)` 提亮，复核对比度 5.69–6.08。 |
| Important | 头部徽标实时预览断言未锚定到头部，任意处出现图标即可通过 | 确认。断言改为 `dialog.querySelectorAll('[data-subject-icon]')` 唯一且命中 `header [data-subject-icon]`。 |
| Important | 列表标记、切换高亮移动、删除二次确认、导出下载、新建 slug 自动/自定义缺少有效测试 | 确认。列表当前标记改为按 `listView` 条件渲染，并新增交互测试覆盖切换后高亮移动、列表标记、删除二次确认、导出调用 `downloadSubjectExport(id)`、slug 自动生成与自定义。 |
| Minor | 省略号按钮 DOM/Tab 顺序被插到卡片打开按钮之前 | 已恢复为打开按钮在前、省略号在后。 |
| Minor | 当前态封面 slug 透明白 .78 对比度约 3.72–4.23 | 已改为 `rgba(255,255,255,.95)`，约 4.65–5.4。 |
| Minor | 当前态保留 1px 主题色边框，与「不使用描边」字面可能冲突 | 设计稿本身有意保留 1px `border-color: color-mix(in srgb, var(--subject-art) 62%, #10111a)` 作为封面边界，高亮靠深色封面、白胶囊、上浮与投影承担，不是描边高亮；不改代码，特此记录取舍。 |
| Minor | `subjects.dialog.slugImmutable` / `export` / `dangerZone` 已无引用 | 已从 `zh-CN` / `en` 删除。 |
| Minor | `container`、`[data-view='list'] .subject-card { min-height: 0 }` 及靠 `display:none` 切换的列表/封面胶囊样式为死代码 | 已移除，改由 `listView` 条件渲染。 |
| Minor | `DialogSection` 无可访问名称 | 已用 `useId()` + `<section aria-labelledby>` + `<h3 id>` 关联。 |

修复后重新验证：`npx tsc --noEmit` 通过；`npx vitest run 'src/app/(app)/subjects' src/components/subjects src/components/layout src/lib/i18n` 22 个文件、196 项通过；改动文件 ESLint 无错误警告；`git diff --check` 通过。
