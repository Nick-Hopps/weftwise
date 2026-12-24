# 主题卡片与主题设置弹窗重设计

## 目的

主题书架里当前主题缺少清晰、好看的识别度，主题卡片信息层次平；主题设置弹窗是单列长表单，缺少分组和即时的外观反馈。按确认的可交互设计稿重做卡片与弹窗，不改变任何主题数据、接口与权限行为。

## 范围与约束

- 只改展示层：`subjects` 页面卡片、主题弹窗、外观选择控件、相关 CSS 与 i18n 文案。不改 API、store 状态、删除/导出/保存的提交口径与缓存刷新逻辑。
- 保留既有行为：点卡片切换主题并跳转首页；点省略号编辑；弹窗焦点栈、Esc/遮罩关闭、退场动效、快速重开重置表单、删除二次确认、创建后自动切换、改名后刷新页面缓存；书架/列表视图偏好持久化。
- 主题卡片改为「封面区 + 内容区」：
  - 封面：浅主题色渐变 + 大号图标水印 + 图标块 + slug；当前主题整块换成深色主题色渐变，显示白底「✓ 当前」胶囊，卡片上浮并带主题色投影；不另加描边高亮或左侧色条，仅保留卡片自身 1px 主题色边框。
  - 内容区：标题、两行描述、细分隔线后的页面数/来源数（带图标）与右侧增强级别胶囊。
  - 列表视图封面缩为左侧色块，当前标记移到标题旁。
  - 无描述的来源计数缺失时保留既有条件渲染。
- 主题设置弹窗改为单栏（约 540px），去掉右侧预览卡：分「基本信息 / 主题外观 / 内容增强 / 管理与危险操作」四段，段间细线分隔；编辑模式才有管理段，导出与删除各占一行，删除需二次确认；新建模式保留 slug 实时预览与自定义 slug。
- 外观选择不再是「徽标预览 + 图标 + 颜色」混排，改为分段标签（图标 8 列网格、颜色 6 个色点带选中外环）；图标与颜色选择实时更新弹窗头部徽标。可访问名称保持 `subjects.icon.*` / `subjects.color.*`，`aria-pressed` 语义不变。
- 深色模式跟随现有 CSS 变量；不新增硬编码浅色假设。
- 同步 `zh-CN` / `en` 文案、相关模块 `AGENTS.md` 与 `CHANGELOG.md`。

## 验收

- 书架默认视图：有且仅有一张当前卡片带深色封面、当前胶囊与 `aria-current="true"`；切换后高亮与胶囊随之移动。
- 列表视图：封面变左侧色块，当前标记显示在标题旁；窄屏不溢出（手工核查，自动化未覆盖）。
- 弹窗：单栏、无预览卡；编辑当前主题时头部显示「当前」标记；切换图标/颜色时头部徽标实时变化；保存后卡片与列表同步更新（缓存失效与 DOM 刷新部分由既有测试覆盖，卡片/列表同步刷新为手工核查）；新建主题含 slug 自动生成与自定义；删除二次确认；导出触发下载地址；Esc/遮罩关闭不保存。
- 现有 `subjects-page`、`subject-dialog-rename`、`workspace-dialogs`、`motion-review` 测试全部通过；新增断言覆盖当前胶囊、列表标记、头部徽标实时预览与单栏结构。
- `tsc --noEmit`、改动文件 ESLint（`ESLINT_USE_FLAT_CONFIG=false npx eslint <改动文件>`，因 `next lint` 在当前 ESLint 9 下不可用）与相关 Vitest 通过。

## 实现与验证记录（2026-12-24）

- 按确认的交互稿实现：卡片改为封面区 + 内容区，当前态为深色主题封面 + 白底「当前」胶囊 + 上浮与主题色投影；列表视图封面缩为左侧色块、当前标记移到标题旁；旧描边高亮与左侧色条样式移除，仅保留卡片自身 1px 主题色边框。弹窗改为 540px 单栏四段，去掉预览卡，头部徽标跟随草稿图标/颜色实时更新，编辑模式管理区含导出与删除两行。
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
| Minor | 当前态保留 1px 主题色边框，与「不使用描边」字面可能冲突 | 该 `border-color` 实际作用于整张 `.subject-card` 的 1px 边框，不是单独的高亮描边；高亮靠深色封面、白胶囊、上浮与投影承担。保留代码并统一 spec/CHANGELOG/AGENTS 措辞为「不另加描边高亮，仅保留卡片自身 1px 主题色边框」。 |
| Minor | `subjects.dialog.slugImmutable` / `export` / `dangerZone` 已无引用 | 已从 `zh-CN` / `en` 删除。 |
| Minor | `container`、`[data-view='list'] .subject-card { min-height: 0 }` 及靠 `display:none` 切换的列表/封面胶囊样式为死代码 | 已移除，改由 `listView` 条件渲染。 |
| Minor | `DialogSection` 无可访问名称 | 已用 `useId()` + `<section aria-labelledby>` + `<h3 id>` 关联。 |

修复后重新验证：`npx tsc --noEmit` 通过；`npx vitest run 'src/app/(app)/subjects' src/components/subjects src/components/layout src/lib/i18n` 22 个文件、196 项通过；改动文件 ESLint 无错误警告；`git diff --check` 通过。

## 独立复评处置（2026-12-24）

复评结论「需修正后再评」：上一轮 9 项中 7 项确认修复、导出测试部分覆盖、1px 边框按取舍保留；本轮新增 1 个 Important 与 5 个 Minor。

| 级别 | 问题 | 核实与处理 |
| --- | --- | --- |
| Important | 列表视图 + 浅色主题 + 当前卡片时，省略号按钮落在浅色内容区却仍是白图标白悬停底，对比度约 1.07–1.08 | 确认。新增 `[data-view='list'] .subject-card[data-active='true'] .subject-dots` 与其 hover 规则，恢复常规前景色与半透明 surface 底；在真实页面浅色列表视图实测计算样式为深色前景 `rgb(80, 86, 104)` + 半透明白底。 |
| Minor | 当前态 1px 边框作用在整卡而非仅封面，且文档仍写「不使用描边」 | 已统一 spec / CHANGELOG / AGENTS 措辞为「不另加描边高亮，仅保留卡片自身 1px 主题色边框」。 |
| Minor | `downloadSubjectExport` 被模块 mock 掉，helper 自身无测试 | 已为 helper 增加可注入 `navigate` 参数并新增 `subjects-api.test.ts`，覆盖 URL 生成与导航调用。 |
| Minor | 验收写「输入名称/描述、切换图标/颜色/增强级别时头部徽标实时变化」与实现范围不符 | 已改为「切换图标/颜色时头部徽标实时变化」。 |
| Minor | 「窄屏不溢出」「保存后卡片/列表 DOM 同步刷新」仅手工验证 | 已在验收与验证记录中标注覆盖方式。 |
| Minor | 弹窗头部改用 `<header>` 可能引入多余 banner landmark（存疑） | 已改为带 `data-dialog-header` 的 `<div>`，测试锚点同步更新。 |

复评修复后重新验证：`npx tsc --noEmit` 通过；`npx vitest run 'src/app/(app)/subjects' src/components/subjects src/components/layout src/lib/i18n` 23 个文件、198 项通过；改动文件 ESLint 无错误警告；`git diff --check` 通过。

## 独立复评通过记录（2026-12-24）

复评结论「通过」，前两轮 Critical / Important 均已核实修复，无新增 Critical / Important。剩余 Minor 处置：

- 弹窗头部「当前」Tag 属设计稿内容但此前未写入 spec/测试：已补入验收并新增「编辑当前主题显示当前标记、编辑其他主题不显示」测试。
- 验收仍写 `npm run lint`：已改为实际执行的改动文件 ESLint 命令。
- 编辑弹窗首帧外观可能先显示默认值再回填（存疑，React 离散事件下通常绘制前冲刷）：记录为已知风险，暂不改初始化逻辑。
- `AppearancePicker` 的 sr-only legend「主题标识 / Subject badge」与分段标题「主题外观 / Appearance」不一致：legend 改为复用 `subjects.dialog.sectionAppearance`，并删除无引用的 `subjects.appearance` key。
- 测试小缺口（新建 slug 提交给 `createSubject` 的参数、`DialogSection` 的 `aria-labelledby` 关联、卡片省略号点击打开编辑弹窗）记入本 spec，后续可按需补强。

复评后 Minor 收尾验证：`npx tsc --noEmit` 通过；`npx vitest run 'src/app/(app)/subjects' src/components/subjects src/components/layout src/lib/i18n` 23 个文件、199 项通过；改动文件 ESLint 无错误警告；`git diff --check` 通过。

## 后续界面优化（2026-12-24）

- 书架封面使用暖纸纹理与双环图标水印，当前胶囊移至徽标旁。标题最多显示两行，列表按可用宽度排版，宽度 ≥680px 时统计靠右，≤450px 时统计独占底行。
- 编辑弹窗头部使用已保存的主题名和卡片同源统计，保留读屏用的设置标题。来源数缺失时省略，零值照常显示。徽标、底纹和图标选中态随外观草稿更新。桌面并排显示名称与只读 slug，窄屏改为上下排列。小于 400px 时图标改用四列，小于 480px 时管理按钮位于说明下方。
- 保留单栏分段、原有提交与切换流程。补上省略号仅打开指定主题设置、统计刷新不覆盖草稿的回归测试。本次后续优化与主题信息生成一同独立评审。
- 验证通过。相关 Vitest 共 23 个文件、206 项，另执行 TypeScript、改动文件 ESLint 和差异检查。在 Chromium 中以模拟数据挂载实际页面组件和弹窗，中英文各测 11 种宽度（320–1080px），检查书架、列表、编辑、新建及删除确认展开后的横向溢出，另核对深色窄屏截图。未操作真实主题数据。

## 弹窗评审修复

- Important：创建等待期间仍能改名、改描述、展开和输入 slug，成功后丢失新输入。已与外观和增强选项同步禁用，保留关闭和取消，失败后恢复编辑。
- Minor：另一窗口改色会重置未提交的名称、图标和增强级别。编辑时按字段保留草稿，未修改项跟随最新主题数据，后台更新可编辑信息后重置危险操作确认。
- 延迟响应和跨窗口刷新三项新测试修前失败、修后通过。主题及布局弹窗回归共 57 项通过。

## 独立复评

`4c003d5e..8eb785b3` 复评通过。初评两项弹窗问题均已修复。新增 Minor 为字段改回原值后，仍可能覆盖另一窗口的后续更新。通过比较最新缓存值移除相同草稿字段，新增「改回原值 → 外部刷新 → 只保存名称」用例，先复现再通过。弹窗相关 58 项测试及 TypeScript 检查通过。

`4c003d5e..0a95fa25` 独立复评通过，已确认改回原值时的处理。新增 Minor 为同一批次内两次提交会在按钮禁用前发出两个请求。用同一个 `act` 触发两次提交，修前实测两次，改为提交前同步标记、请求结束后释放，修后只请求一次。主题组件与工作区弹窗 48 项回归通过，包含失败重试。
