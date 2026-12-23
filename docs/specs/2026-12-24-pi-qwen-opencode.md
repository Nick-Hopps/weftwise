# Pi、Qwen Code 与 OpenCode 文本路由

## 目的和边界

在现有 API 和四种本地客户端架构上，复用本机 CLI 配好的服务，为用户提供更多文本模型选择。沿用模型输出校验、应用工具授权与知识写入链路，不新增内容护栏或改变成文流程。只改新客户端的执行、发现、配置及说明，不切换现有默认模型，不修改本机登录、订阅或工作区配置。

## 范围

- 复用设置弹窗按 PATH 自动扫描。增加 pi，激活 qwen 和 opencode。只提示已安装，登录及模型权限由调用验证。中英文均说明如何在客户端配置与按量计费风险。
- 三个严格的免钥 provider 分别为 `pi-cli`、`qwen-code`、`opencode-cli`，自动候选名为 `local-pi`、`local-qwen`、`local-opencode`。支持 default 和指定模型、按需持久化、同类复用及重名避让。只用于文本任务，不改变图片、视觉核查或向量任务。
- 固定命令和参数，私有临时目录、stdin、环境白名单，不传入应用密钥和私有 HTTP 头。禁用客户端工具，只交付经现有 WEFTWISE_CALL / WEFTWISE_TEXT 与 SDK 校验的结果。信任边界是用户本机安装的客户端与其全局配置。
- 按各自协议解析响应，拒绝工具、额外轮次、异常、截断、超时和取消。只认成功终态且进程正常退出。用量按单轮结算一次，不累加快照或重复计算缓存。OpenCode 按原生文本块交付。

## 验收

1. 自动发现不执行新客户端。设置能分配、保存、重读，并区分安装、登录和费用。新旧配置均可解析，原有任务与专用服务不变。
2. 以隔离的合成数据覆盖文本、JSON、应用工具、异常终态、取消、用量及权限边界。真实 CLI 优先连接本地模拟服务。无额外授权不使用线上账号，不做全局安装。
3. 在任务分支上运行相关测试、全量测试、类型检查、lint 与 diff 检查，记录真实客户端版本和未验证项。

## 实施与验证

- 在本地 main 的 f694df1a 上扩展 CLI 路由。Pi 1.10.0 已在 PATH，Qwen Code 0.31.0 和 OpenCode 1.19.6 只在临时目录验证。没有全局安装、修改原工作区配置或向线上模型发送内容。未验收 Windows、真实账号登录、可用套餐、服务商限流或第三方插件。
- [Pi JSON 事件](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/json.md)以 message_end 中的 assistant 为准，校验 turn_end，等到无重试且 agent_settled 未中止才交付。输入合并缓存读写，输出已含推理。临时目录运行时禁用工具、扩展、MCP、技能、模板、上下文文件和会话保存。
- [Qwen Code 非交互调用](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/)在安全模式下会忽略 core-tools，通配符排除后实测仍发送六个工具。改用逐个排除、零工具调用上限和 init 双空列表校验，客户端升级后新增工具将拒绝调用。模型返回 length 时 CLI 会尝试恢复，不能把前段回答交付给工具。模拟 retry 和丢失 result 时先复现用量回调为零，改为优先读取 result 总量，缺失时只结算已收到的 assistant 用量，三个回归用例均通过。
- [OpenCode CLI](https://opencode.ai/docs/cli/) 用 run、pure、固定标题及专用主代理，限制[工具权限](https://opencode.ai/docs/permissions/)，关闭自动分享、摘要和压缩。只交付同会话同消息的块，要求 step_finish 为 stop。模拟推理 Token 后核对其 output 和 reasoning 分列，需合并。临时自定义网关可用。通过测试标记确认即使工具列表为空，用户配置的 MCP 进程仍可能在启动时运行，任务表单和连接说明均对此提示。只在可信本机环境中使用。客户端自行管理历史。
- 三种真实 CLI 分别用隔离 HOME、合成提示词和本地模拟服务跑通 default 文本、指定模型的 JSON 和应用工具请求。每次模拟输入 17、缓存读取 5、输出 3，共 20，模型端未收到原生工具。另向每种客户端返回未注册工具请求，三次均被拒绝。测试只验证本机协议与权限处理，无法证明账号可用。
- Chromium 在 1320、375、320 像素，中英文和明暗模式下核对打开设置时自动扫描、本地订阅、选择三个客户端、模型图标、保存与重开，确认无横向溢出。用临时配置与数据库，模拟其他客户端的登录状态，发现与读写走实际接口。第一次增加 MCP 提示断言时同时匹配了隐藏页签，改为仅查询当前表单，15 项组件测试通过。
- 最终分支验证通过。npm test 共 516 个文件、5444 项，tsc --noEmit、npm run lint、npm run build 和 git diff --check 通过。23 条 lint 警告均在未修改文件，Next.js 提示主工作区与独立 worktree 有多份 lockfile。
