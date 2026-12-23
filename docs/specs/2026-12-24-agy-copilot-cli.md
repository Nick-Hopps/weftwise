# Antigravity CLI 与 GitHub Copilot CLI

## 目的与范围

为默认文本模型和各文本任务接入 agy 与 copilot，复用当前登录和 Weftwise 的统一路由、工具校验及用量口径。保持自动成文流程、可信内容目标和轻量护栏，不改变写入权限。其他 CLI 仅调研并列出适配建议。

## 约束

- 支持本机登录和显式模型 ID，default 交给客户端。安装、账号状态与实际推理分开。不得从安装推断订阅或额度，不实施新 OAuth。保留自动发现、访问限制和凭据隔离。
- 用固定命令、参数和环境白名单，在独立临时工作目录经 stdin 单轮调用。限制客户端工具，应用工具仅由现有 SDK 协议和权限检查执行。禁止将 CLI 诊断、身份及思考内容转发到页面。
- 保留流式文本、结构化输出、工具和正文协议，进程出错、取消、缺终态或违规调用不交付工具。用量以客户端最终报告为准，不编造缺失数据。保留 CLI 超时、进程组回收和输出上限。
- 不修改真实 llm-config.json、既有账号或默认任务。专用图像、视觉核查和向量路由维持原规则。

## 验收

配置与示例通过校验，任务编辑可选择和保存新客户端，登录状态与指引真实，模拟进程覆盖参数、输入、终态、用量、工具和异常。真实验收仅使用合成提示词，每个新增 CLI 最多 4 次推理。调研对照官方文档，区分已接入、仅发现和待适配。

## 实施与验证（2026-12-24）

- 增加 `antigravity-cli` 和 `github-copilot-cli`，默认入口为 `local-agy`、`local-copilot`。遵循原有同类配置复用、同名避让和按需写入策略。用户确认 Copilot 仅临时安装验证。没有修改宿主机的任务配置和登录状态。
- [Antigravity 非交互协议](https://antigravity.google/docs/cli/headless/) 用一条 user 输入及 init、step_update、result。按[授权规则](https://antigravity.google/docs/permissions/)为本次运行配置 deny，拒绝工具与子代理事件。agy 1.6.2 的 login --status 仅按退出码标记连接，不能确认订阅。
- [GitHub Copilot 程序化接口](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference) 使用管道输入、单轮 assistant 事件与 result。临时安装的 1.0.129 无独立 login --status，不启动登录或探测推理。空 --available-tools 在离线对照中仍传入工具，改用未注册保留名后模拟服务三轮均收到 0 个工具。最终 Token 来自退出时生成的独立 usage.json，模型维度汇总一次，不用 premiumRequests 推算。
- **权限边界** 两者均在临时目录执行，输入中的 @ 在 JSON 内转义。现有用户级配置、hooks、历史保存和官方客户端内部行为仍受各 CLI 控制，临时工作目录不等于系统级隔离。只在受信本机启用。CLI 升级应复验权限、事件顺序和计量字段。
- **真实调用** 仅合成输入，无额外重试。agy 共 4 次，直接文本输出 APPLE 成功（输入 9699、输出 1386），通过适配器交付 finish 工具请求成功（9808、1415）、返回结构化 PEAR 成功（9770、1405），最后一次适配器纯文本流在验收脚本的 85 秒限制内未完成，未获得终态用量。项目原有默认 8 分钟超时不变。4 次额度已用完，未再请求。前 3 次合计 33483 Token，不包含超时调用。CLI 的缓存读取字段有时大于输入，不叠加进总量。
- **Copilot** 两次线上尝试均在拉取模型列表时失败，CLI 日志显示 403，无本次账号可用的推理实证。第二次用量文件为 0 个用户请求。未切换账号或使用替代令牌。真实 CLI 连接本机离线模拟端点后，适配器的流式文本、JSON、工具请求均通过，三次分别回收模拟输入 17、输出 3、缓存读 5。离线对照不消耗线上额度。
- **回归** 初验发现 Copilot 输出终态再非零退出会漏记用量，已改为先结算再拒绝交付。同一回归测试四个客户端全部通过。同步示例配置的四种 Provider 集合及新增界面提示断言。专用任务不变，私有请求头不可经两个新增 CLI 转发到其他 API。
- **浏览器** 隔离库和测试配置，登录状态模拟，发现、读写和图标使用实际接口。Chromium 在 1320、375、320 像素、中英文和明暗模式下发现四个 CLI，逐一选择两个新客户端、保存、重开核对。未在 Windows 上实测。

- **最终验证** `npm test` 共 515 个文件、5275 项通过，`tsc --noEmit`、`npm run lint`、`git diff --check` 通过。lint 含既有警告。初版提交后的评审处置见下文。

## 独立评审处置

初评范围 `4dbc5aa3..54d7a352`。未发现 Critical，以下两项已核实并处理。

- Important。Copilot 返回首个 result 后若再收到重复 result、session.error、损坏的 JSONL 或取消信号，原先在 close 直接拒绝，已经写入的 Token 无法记入用量和任务预算。现在先保存失败原因，待进程关闭后仅处理首个 result 的用量，再抛原错误，失败调用的工具请求不交给 SDK。
- Minor。按 task-router 的逐字段合并规则更正 README，单独配置 model 的任务仍继承默认 profile。
- 四项新增回归在修复前均复现漏记，修复后与四种 CLI 的异常退出用例共 8 项通过。类型检查及相关 lint 通过。初评阶段使用临时 Copilot CLI 和本地模拟服务验证文本、JSON、应用工具三种输出，均无原生工具。未追加线上推理。修正后按原基准复评完整差异。

独立复评 `4dbc5aa3..3e54e615` 确认两项原问题均已解决，未发现新的阻塞问题。另有一项 Minor，取消回归只等待子进程写入标记，高负载时父进程可能尚未解析 result。已改为同时确认用量文件就绪和父进程解析成功才触发取消。8 项相关测试通过，单项取消测试另行重复 3 次均通过。

## 后续适配调研（2026-12-24）

以个人知识库中复用现有登录、控制客户端工具、结构化流、用量与维护成本排序。没有可靠的统一装机量数据，此表是项目优先级，不是市场份额排名。除了已接入的四种客户端，下列工具均未在本轮新增执行能力。现有八项扫描中仍有 Qwen Code、OpenCode、Kimi Code、Mistral Vibe 仅供查看。

| 建议 | 工具与官方资料 | 依据和下一步核验 |
|---|---|---|
| 优先 | [Pi](https://github.com/earendil-works/pi/tree/main/packages/coding-agent) | 本机 PATH 已找到 pi 1.10.0。本机帮助确认 JSON、无会话、禁工具、禁扩展、禁 MCP、禁技能和禁上下文文件开关。先验证能复用哪些账号、对长输入和最终用量的支持。需新增安装检测。 |
| 优先 | [Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/) | 已检测。提供 stream-json、增量和 safe-mode，优先验证单轮 stdin、完全禁用原生工具及可用套餐的知识库使用范围。 |
| 优先 | [OpenCode](https://opencode.ai/docs/cli/commands) | 已检测。run 支持 JSON 事件，一个适配器可覆盖多种已配置的服务。先检查[权限规则](https://opencode.ai/docs/permissions/)、隔离运行、插件和令牌归因。与通用兼容 API 的覆盖有重叠。 |
| 有对应账号再做 | [Mistral Vibe](https://docs.mistral.ai/vibe/code/cli/work-with-cli) | 已检测。有流式输出、工具过滤、轮次限制和独立用量导出，须核实不同版本的非交互权限默认值。 |
| 有对应账号再做 | [Kimi Code](https://moonshotai.github.io/kimi-cli/en/customization/print-mode.html) | 已检测。有流式输入输出。文档提示 print 会自动审批，先验证能否配置无工具 agent，不能仅靠提示词阻止执行。 |
| 按需 | [Qoder](https://docs.qoder.com/cli/working-modes)、[Kiro](https://kiro.dev/docs/cli/headless/)、[Amp](https://ampcode.com/docs/cli/execute-mode) | 有非交互或 JSON 事件入口，若实际有对应订阅再核对权限、网络、用量和可选模型。 |
| 按需 | [Grok CLI](https://docs.grok.com/build/cli/headless-scripting)、[Droid](https://docs.factory.com/droid-exec/overview)、[Kilo](https://kilo.ai/docs/code-with-ai/platforms/cli-reference)、[Cline](https://docs.cline.bot/cline-overview)、[Aider](https://aider.chat/docs/scripting.html) | 有脚本或无界面入口。Cursor 的原 [headless 文档](https://cursor.com/docs/cli/headless) 当前跳转到 Grok，旧客户端兼容性需另测。Droid 默认只读仍可读文件及执行只读命令。与现有模型入口相比暂不优先。 |
| 暂缓 | [Gemini CLI](https://github.com/google-gemini/gemini-cli/discussions/28017) | 官方已停止原个人免费、Google AI Pro/Ultra 的 Gemini CLI 请求。个人订阅先走 Antigravity，独立 API 可用现有 Google Provider。企业授权按需另评。 |

新客户端进入正式路由前，至少验证合成文本、结构化结果、应用工具调用、无原生工具、异常终态、超时取消、用量只结算一次和登录边界。CLI 可用性不保证具体订阅允许后台自动化，需核对账号和套餐。
