# 实时采集工作台

Nick 选择交互稿的完整方案 A。用户能在等待中了解选题、阅读已保存的内容和对应原文，提前选择首读，离开后能从任务入口回到同一进度。保持自动成文、轻量校验、一次 Saga 提交。演示控制不进入产品。

## 约束与选择

- 保留现有文件、文本、URL、简报、多源、并发、取消、认证、断点和复用语义，不改模型输入、推理次数和发布边界。
- 预览只读完整检查点。大纲和连续小节可先看，单次写作在初稿保存后开放。图位先用文字，已保存的图片按任务、主题和文章校验，未入库的草稿只给阅读能力。重试重建真实状态，不以 run-started 计数。
- 采用已有来源保留边界，优先对应分块，无法精确定位时明确为来源摘录，缺少保存文本时仅展示可用来源入口。不额外保存临时网页、授权信息或正文到事件。首读默认当前标签页，按主题和任务隔离，允许取消和改选。
- 完成时显示仍存在的非辅助文章及当前实际出链，按主题阅读路线推荐。没有变更基线的旧任务不推断新增关系。首读已失效就回到推荐顺序。跨主题跳转显式定位。
- SSE 断线、排队、等待推理、保存中、自动重试、可恢复失败与取消分开。增强关闭时隐藏未执行步骤。核查范围使用实际结果。
- 桌面双栏，窄屏局部横滑或换行，保留明暗主题、中英本地化。后台任务入口展示文章进度及成果入口。无计划、旧事件、请求失败时仍可查看已有任务和操作。

## 验收

用临时 SQLite 和 vault、模拟模型及浏览器验证计划、分节、整页、附件隔离、续跑、终态切换、后台首读与结果退化。全量 Vitest、类型、lint、构建和差异检查。评审、合并、清理另按授权。

## 实现与验证记录

- Nick 确认首读仅当前标签页保留。读取登录网页等来源时沿用原有保存边界，未保存内容只给可用原链接。对照默认不读取整本资料，最多 12 个来源，每份至多 5 块、6,000 字符。
- 实现复用 job、预览检查点和已提交文章，不保存第二套草稿。SSE 仅新增阶段与保存信号。对照切换时保留当前文章，过期的任务、主题、重连和选篇响应不得串入。完成时使用当前出链和目标标题，可跳转至跨主题目标。没有可靠的历史链接差集，界面不宣称这些关联是本次新增。
- 先复现缺少事件与接口、初稿过早计数、切换来源标签丢失、断线误报、缺少后台首读入口和旧结果损坏。首次全套测试发现顶栏逐条查检查点，改为单次按在途任务分组查询。专门测试验证自动复用摘要和主题、鉴权、取消、附件隔离。
- 2026-12-20 在 feat/ingest-studio 运行 `npm test`，497 个文件共 4,974 项通过，退出 0。`npx --no-install tsc --noEmit` 无输出，退出 0。`npm run lint` 退出 0，23 个既有警告。首次沙箱构建因 Google Fonts 域名解析失败，允许下载字体后修复预览查询类型推断。隔离环境 `npm run build` 生成 47 个静态页面，含动态采集预览路由，退出 0。Next 提示嵌套 worktree 有多个 lockfile。`git diff --check` 无输出，退出 0。
- Chromium 生产构建验收使用临时 SQLite、vault、模拟的检查点、图片和事件，真实预览接口、SSE、重试接口与导航。1390×960 和 390×844 下选择、对照和刷新，后台返回后模拟超时，续跑从 2/4 到 3/4，WebP 解码、完成后选择首读和查看关联。脚本输出 resume OK、illustration、complete、OK，退出 0。未请求真实外部模型，没有测量生成耗时、内容质量或用户转化。
- 初版仅功能分支，未合并或发布。

## 独立评审与处置

三位评审者分别以 `7e7f7aa3..7f012929` 和本规格为输入。重复发现采用较高等级。没有 Critical。每项均核对了对应代码路径，修复前通过测试复现。

| 等级 | 问题 | 处置与验证重点 |
|---|---|---|
| Important | 首次请求阻塞时 refetch 复用旧响应 | 查询键包含尝试边界、最后一个有效里程碑，慢请求和 URL 重新抓取分开测试 |
| Important | 旧任务没有增强标志也打勾 | 缺少声明时依照观察到的可选阶段，旧任务不补做 |
| Important | 切篇或空结果重新使用旧推荐 | 切篇保留同轮目录，清空正文和摘录。空目录有效，只有预览失败才走旧接口 |
| Important | 关闭增强续跑仍展示旧增强稿与图片 | 按本轮实际规划限制稿件、状态与图片，网址重抓时隐藏旧稿和旧摘录 |
| Important | 续跑遗漏已复用的核查范围 | 仅在编排器明确复用后恢复对应文章的核查结果。改稿或重新抓取会切断继承 |
| Important | 截断发生在整本资料读入之后 | 每个 sidecar 在同一描述符上先检查 512 KiB 上限，超限只返回来源入口。2 MiB 样本验证不再读入全文 |
| Minor | 手动续跑显示自动重试 | 手动、认证和自动分别展示，未再次开工前为排队状态 |
| Minor | 打开中的大纲在初稿和增强稿替换后过期 | 依据当前渲染标题重建大纲 |
| Minor | 路线缺项时推荐顺序不一致 | 复用 sortByReadingPath 对缺项按标题、slug 排序 |

定向测试 `npm test -- 'jobs/[id]/preview' source-store.test ingest-studio.test use-ingest-preview.test ingest-workbench-research ingest-phase.test orchestrator.test.ts`，7 个文件 136 项通过，退出 0。`npx --no-install tsc --noEmit` 无输出，退出 0。

### 首次复评后补充

两位新评审者复核 `7e7f7aa3..42ac1cdf`。首轮请求竞态、可选阶段、空目录、核查复用、重试文案与大纲修复成立。以下边界再做了失败测试和修复。

- Important：SQLite 重建与 ZIP 恢复可能把整本分块写入 metadata_json。预览在 SQL 内先限制行数和单行字节数，超过 512 KiB 的字段不会回到 JS，文件侧限制不变。
- Important：网页来源与块号在重抓后能复用。新 URL 和多源任务记录有序分块的 SHA-256 摘要。缺少版本、内容变化或新任务还在排队时只展示入口，不使用其他任务的网页正文。
- Important：任务事件过期后不再默认开放全部检查点。没有当前分块或规划证据时隐藏旧稿，不删除原有断点。重新开始后按实际阶段恢复。
- Minor：后台进度与详情共同按本轮信号过滤。完成目录降级同样按主题路线选篇。配图保存不终止页面增强中的提示。

`npm test -- 'jobs/[id]/preview' ingest-service.test ingest-studio.test ingest-workbench-research task-center.test` 首轮修正前 7 项新增失败，修正后 143 项通过，退出 0。类型检查退出 0。

### 第二次复评后补充

两位新评审者检查 `7e7f7aa3..6055beb0`。单 URL、重建大字段、日志清理等修复成立。另核实以下问题。

- Important：多源任务重新取文后仍可能沿用旧稿。新增 reuseSources 信号。逐来源核对全部复用版本，缺少起点或任一轮版本不符时，只保留该来源入口。两次续跑和完成后均验证，未变化的其他来源仍可对照。
- Minor：首页断线时停止展示缓存写作进度。最近 1,200 条事件保留本轮规划，重试不继承。
- Minor：ZIP 导入到不同内部主题 ID 后，原 sidecar 仍可能含旧 ID。保留拒绝读取该摘录的隔离规则，只给来源入口。本需求不重写导入身份或放宽主题校验。

`npm test -- 'jobs/[id]/preview' ingest-service.test dashboard-studio ingest-progress.test` 首轮 4 个失败，修复后 61 项通过，退出 0，随后扩充多源新建及续跑处理器验证，62 项通过，退出 0。

### 第三次复评

独立评审 `7e7f7aa3..40f04726` 未发现遗留 Critical 或 Important。多源逐项版本比对、首页断线和长任务的阶段保留修复有效。

- Minor：Worker 租约重领不会发 retrying。回归先观察到首页为 4，详情为 0，现共同在 ingest:start 时重置。`npm test -- ingest-phase.test ingest-progress.test dashboard-studio` 14 项通过，退出 0。
- 验证中发现测试 EventSource 的 this 别名违反 ESLint，改用已有的实例数组模式。重跑 lint 退出 0，23 条既有警告。临时数据库的 Chromium 生产构建验收覆盖慢响应、手动排队、续跑、大纲更新、配图保存时继续增强、未核查提示和首读，退出 0。

### 第四次复评

`7e7f7aa3..43efcdef` 的独立评审确认阶段重置有效，同时发现重领交错的另一种情况。

- Important：上一轮推理迟到时，检查点与事件原来只按 job ID 写入。现按 running、attempt_count、取消状态在同一写事务内校验采集执行权。旧句柄不能覆盖、删单条或清空新轮次，旧 Worker 的兜底取消也必须匹配轮次。Saga 在已有的持锁回调中复核执行权。保留重领前已存的合法检查点，未改变已有 Saga 补偿机制和用户手动取消路径。
- Minor：首页与详情共用历史任务可选阶段判定。仅启用 Bearer 的兼容部署通过站内认证请求预览图并在卸载后释放对象地址，Cookie 部署保留原生加载。
- 五项回归先失败。真实 SQLite 的旧轮次业务事件、迟到取消、检查点增删清理、持锁前失效、历史阶段和配图认证分别验证。后端组合 117 项、含前端组合 80 项通过（有重叠），退出 0。类型检查和 lint 退出 0。

### 第五次复评

独立核查 `7e7f7aa3..a3a37547`，无遗留 Critical 或 Important。迟到的检查点、事件、取消、历史任务阶段与 Bearer 图片修复有效。

- Minor：领取次数已自增而开始事件尚未写入时，早期失败或立即打开详情会短暂暴露上轮状态。分块与规划信号增加 attempt，后台与预览在同一快照核对领取次数。旧事件仅在首次领取时可兼容，保留原断点供续跑。新增测试覆盖重领、立即失败和第三轮恢复，4 个用例先失败，修改后 `npm test -- 'jobs/[id]/preview' ingest-service.test task-center.test` 95 项通过，退出 0。
- 验证了等待 vault 锁时失效，未模拟实际 Git 提交过程中 Worker 丢失租约。

### 第六次复评

`7e7f7aa3..eb4ac370` 复评确认预览 API 和任务概览已隔离重领前的稿件，无遗留 Critical 或 Important。另有 Minor：若新执行者检查来源时失败，尚未发 start，详情时间线仍有上次活动。界面现在核对分块、规划信号与预览快照轮次，在这种情况下只给本次错误，不复用旧阶段。失败测试复现后 `npm test -- ingest-studio.test ingest-phase.test ingest-progress.test` 24 项通过，退出 0。

### 第七次复评

`7e7f7aa3..18bdece7` 复评无 Critical 或 Important。Minor：若旧轮次尚未分块或日志清理后仅剩孤立小节，原先无法判断其归属。单源和多源的 start 也传领取次数，重领后找不到本轮证据时隐藏孤立动态，保留排队回执。修复前 4 项失败，修复后 `npm test -- ingest-phase.test ingest-service.test ingest-studio.test ingest-progress.test` 63 项通过，退出 0。

### 第八次复评

`7e7f7aa3..20dc5a6c` 复评无 Critical 或 Important。Minor：上次的孤立小节处理依赖详情预览轮次。首页改用已有任务摘要中的领取次数，失败和断线详情拿不到预览时不展示未经确认的阶段，错误和可执行操作独立保留。两项用例先失败，`npm test -- ingest-studio.test task-activity.test dashboard-studio ingest-workbench-research ingest-terminal` 74 项通过，退出 0。

### 第九次复评

独立检查 `7e7f7aa3..ca4a0b2c`，未发现 Critical 或 Important。首页与失败、断线详情的轮次处理有效。Chromium 隔离验收输出 `late request isolated`、`resume OK`、`unverified restored`、`OK`，退出 0。

- Minor：基线失败按钮按已保存页数提示继续，单 URL 重新抓取成功后实际清空旧断点。现优先显示登录，再按开始事件的来源类型判断。单网页提示重新抓取，文件、简报及多源有断点时保留续跑，日志缺少来源类型时只提示重试。未改抓取行为和数据边界。
- `npm test -- ingest-workbench-research` 修改前 2 项失败，单网页和未知来源均误报可继续。修改后 `npm test -- ingest-workbench-research ingest-studio.test ingest-terminal` 3 个文件 62 项通过，退出 0。`npx --no-install tsc --noEmit` 无输出，`npm run lint` 23 条既有警告，均退出 0。

### 最终复评与验证

独立复评 `ca4a0b2c..55d3aa6c` 未发现 Critical、Important 或 Minor。与前次完整评审合计覆盖 `7e7f7aa3..55d3aa6c`。已复核单网页、其他可续跑来源、来源缺失、认证优先级和 SSE 事件结构。分支为 `feat/ingest-studio`，版本钩子更新至 1.8.10。

| 本轮命令 | 输出摘要 | 退出码 |
|---|---|---|
| `npm test -- --minWorkers=1 --maxWorkers=4` | 498 个文件、5,014 项测试通过，57.79 秒 | 0 |
| `npx --no-install tsc --noEmit` | 无输出 | 0 |
| `npm run lint` | 23 条既有警告，无错误 | 0 |
| `VAULT_PATH=/private/tmp/ww-review-55d3/vault DATABASE_PATH=/private/tmp/ww-review-55d3/wiki.db NEXT_TELEMETRY_DISABLED=1 npm run build` | 编译成功，静态页 47/47，提示嵌套 worktree 多个 lockfile 和浏览器数据过期 | 0 |
| `git diff --check 7e7f7aa3..55d3aa6c` | 无输出 | 0 |

使用上述临时环境运行 `node_modules/.bin/next start --hostname 127.0.0.1 --port 43287` 和临时验收脚本 `node /private/tmp/ww-review-55d3/check.cjs`。Next 提示 standalone 启动方式，页面和接口实际可用。Chromium 输出 desktop、late request isolated、mobile、retry、manual retry queued、resume OK、outline updated、enricher active after figure、illustration、complete、unverified restored、url-refetch、OK，退出 0。人工核对失败截图，接口保留 1/2 篇时单网页显示「重新抓取并重试」，文件仍显示「继续 · 1/3 个页面」。首读、切到后台、刷新、原文对照、过期请求、续跑、配图和完成态均使用隔离样本。

较早一轮并行构建时 model-auth 测试读取 logout.pid 出现 ENOENT，单独重跑 16 项通过，之后分开运行全量测试和构建，未调整测试阈值。未请求真实外部模型或登录网页，未模拟 Git 提交中途失去租约。ZIP 跨主题身份变更导致摘录降级的限制见第二次复评。未合并或发布。
