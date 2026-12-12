# 本机 Codex 和 Claude Code 文本模型

## 目的与已确认选择

Nick 在个人电脑上运行 Web 和 Worker，沿用终端的 CLI 身份。只加 `codex-cli` 与 `claude-code` 两个 Provider。Claude Code 的账户和自定义网关都由其本机配置决定。暂不接管 OAuth、账户管理或计费，也不按认证方式拆出第三个 Provider。

范围为全部文本任务，包括导入、解释、Ask AI、Fix、Curate 及开放的阶段任务。图片生成、看图核查、向量保持独立路由。沿用 llm-config.json 选择，不替换已有用户配置。示例里演示可选 profile，文档提供可直接使用的配置。

## 约束

- 两个进程共用模型工厂。以 AI SDK 5 LanguageModelV2 接入，保持调用点原有 streamText、streamObject、结构校验、工具循环、权限、预算、审批和 Saga。每个模型步骤用独立 CLI 进程，重传该步历史，禁止依赖上一步隐式会话。
- CLI 只输出正文、JSON 或一个候选工具请求。只传当前步骤可见的工具及参数模式。工具请求通过 SDK 现有校验和执行路径回填，无法识别的请求拒绝执行。写工具和 finish 不另开入口。
- 固定程序与选项，资料用 stdin，独立临时工作目录，禁用 CLI 自带执行能力和用户扩展，避免将项目密钥传给 CLI。保留必要的客户端登录和网关环境；不读写凭据文件、不记录原始子进程输出。失败、超时、取消、输出过大、缺失终态均不能当作有效答复。
- 按客户端终态报告的用量记录每一步，重试也计入总量。无自动切换计费来源。支持指定模型和 CLI 默认模型；不承诺 CLI 能执行原 API 的所有采样参数或逐字流式输出。

## 成功标准

1. 原配置仍然有效。Web 和 Worker 可以按任务混用 API、两种 CLI。单独使用 CLI 文本任务不需要在 Weftwise 填密钥。
2. 两个 Provider 都能通过真实 SDK 的纯文本、结构化对象、带工具多步、末步 finish 及错误测试。验证禁止工具越权、隔离环境、取消/超时、用量和不探测。
3. 运行类型检查、全量测试、lint、build 和差异检查。真实 CLI 验收只用合成输入，各最多四次调用，不发送用户文档、代码或 Wiki；分别记录实测和未测部分。

## 独立发布验证

从 `0.155.0` 提取 CLI 接入。API 延续原有用量统计，CLI 按终态逐步记账。验收脚本直接从 SDK 读取工具步骤。模拟两个客户端的文本、对象和两步工具共 6 项通过。运行了 4187 项测试，类型检查、lint 和构建均通过。下文保留原集成环境的实现和验证记录。

## 实现与验证记录

- 采用两个独立的文本 Provider。配置示例选择 Claude Code 为通用默认，Codex 负责问答。产品没有自动改写用户现有路由。
- 两个 CLI 通过 stdin 接受文本。结构化任务随输入附 schema，在应用侧完成 JSON 解析和 Zod 校验。带工具时以首行协议分开原始 Markdown 和单次工具请求，每步经原 SDK 工具链回灌。若客户端未遵循协议则报错，不解析任意 Markdown 来执行工具。
- 实测当前机器在 Codex 配置覆盖空 mcp_servers 后仍列出已启用的服务。为隔离这些服务，Codex 使用 --ignore-user-config 和已保存登录。不会加载 config.toml 的自定义供应商及默认模型。Claude Code 使用用户级设置与安全模式。CLI 仍可能包含自身的上下文，不把 CLI 用量当成纯业务提示词。
- 首轮测试新增的 16 项在配置识别阶段失败。接入真实 SDK 后，组合路径的测试复现了提交 finish 后仍调用至步数上限（预期 2 次，实际 3 次），且 Query、Fix、Curate 只记录末轮用量。现限 CLI 路径在捕获 finish 后停止并按累计用量记账。追加的运行中取消测试先收到 LLMProviderError，接通轮询信号后按 AgentCancelled 退出。
- 当前 CLI 文本路由不承诺采样参数、maxTokens 硬限制或逐字流式。Codex 选最终消息，Claude 支持增量。非零退出、超时、超限、无终态和未授权工具均失败。只测试本人在受控电脑上运行的模式。未在多用户、容器或其他操作系统中实测。

### 真实模型验收

2026-12-12 在本机使用 codex-cli 0.177.3 与 Claude Code 2.1.346，默认模型，仅发合成输入。每个 CLI 依次执行下列三项，调用次数分别为 1、2、1。两个工具步骤分别请求和读取模拟 lookup 工具的结果。没有向模型发送真实文档或 Wiki，也没有对真实数据执行写入任务。

| 命令 | 结果 | 输入 / 输出 tokens | 退出码 |
|---|---|---|---|
| `node --import tsx scripts/smoke-cli-provider.ts codex-cli object` | object OK | 13947 / 9 | 0 |
| `node --import tsx scripts/smoke-cli-provider.ts codex-cli tool` | tool OK | 28175 / 33 | 0 |
| `node --import tsx scripts/smoke-cli-provider.ts codex-cli text` | text OK | 13885 / 6 | 0 |
| `node --import tsx scripts/smoke-cli-provider.ts claude-code object` | object OK | 2051 / 9 | 0 |
| `node --import tsx scripts/smoke-cli-provider.ts claude-code tool` | tool OK | 4524 / 715 | 0 |
| `node --import tsx scripts/smoke-cli-provider.ts claude-code text` | text OK | 1946 / 4 | 0 |

以上为 CLI 报告值，含缓存和客户端上下文，无法据此换算实际费用或订阅扣减。本机 Claude Code 配有自定义网关，没有另切至 Claude 官网订阅复测。真实调用用完双方约定的上限，后续取消、记账和异常处理只做离线验证。

### 分支验证

| 命令 | 输出摘要 | 退出码 |
|---|---|---|
| `npm test -- src/server/llm/__tests__/cli-provider.test.ts` | 25 passed | 0 |
| `npm test` | 448 files, 4350 tests passed | 0 |
| `npx --no-install tsc --noEmit` | 无输出 | 0 |
| `npm run lint` | 既有文件有 warning，本次改动文件无新增告警 | 0 |
| `npm run build` | 首次沙盒内下载 Google Fonts 失败，允许联网后 Compiled successfully，生成生产路由。嵌套 worktree 有多 lockfile 提示 | 1 → 0 |
| `git diff --check` | 无输出 | 0 |

### 2026-12-12 独立代码评审

两名评审者分别只读本规格与 `d3db7b2e..1c06df8a` 的差异。随后用真实 AI SDK 和模拟 CLI 复核，另检查了流式 API 的消费端。存储、工具及资料均为测试替身。没有新增真实模型调用。未发现 Critical，以下五项 Important 待修，暂缓合并。超时消费、错误诊断和部分记账路径沿用现有实现，纳入本次评审是因为新 Provider 同样受影响。

| 级别 | 复核结果 | 处置建议 |
|---|---|---|
| Important | `query/route.ts` 忽略 SDK 的 `abort`，`explain-cards/route.ts` 只消费 `textStream`。模拟 Claude 发出 `half` 后超时，两个 POST 均将半截文本交给保存逻辑并发出 `done`。Codex 无正文超时时 Query 保存了无上下文答复。非零退出对照组正确报错 | 两处都检查流终态，区分断连和路由超时。超时不得完成卡片、追加对话或发出 `done` |
| Important | `agent-loop.ts` 与 `provider-registry.ts` 在收尾依赖两秒轮询的缓存。模拟进程启动后取消，约 0.2 秒返回，仍发出 `agent:run-completed`。Fix 模拟工具也执行了一次并进入下一轮 | 在执行工具、进入下一步和成功或异常返回前复查取消源，保留对长进程的主动中止 |
| Important | `cli-events.ts` 接受普通答复、`turn.completed`、另一条工具请求、零退出这一异常序列，授权工具被执行一次。单独缺失终态时执行零次 | 让终态只确认对应回复，拒绝终态后的新消息和轮次。未观察到真实 CLI 乱序或工具越权 |
| Important | `cli-model.ts` 取得用量后若工具协议错误，调用链直接失败。两步各 10 输入、4 输出，Ingest、Query、Fix、Curate 均未登记用量，Ingest 也未扣预算。连续两次结构校验失败时 Ingest 只记 14，统一结构化入口未记账 | 按每次已报告的终态独立累计，失败和重试均结算一次，避免成功路径重复计入，保留 API 的单轮网关判定口径 |
| Important | 两种 CLI 的结构化结果未通过校验时，合成标记进入 `agent:error.rawText` 和统一入口的控制台日志。无效 JSON 还进入重试事件的 `detail`。这里是模型答复片段，未发现读取凭据或转发完整 JSONL 的证据 | 对 CLI 错误只保留错误分类、字段路径等安全信息，同时检查嵌套的 `cause`、重试诊断和任务事件 |
| Minor | 现有取消测试只断言拒绝。独立检查两个模拟进程均在轮询后退出，未复现进程残留 | 用启动标记和 PID 存活检查锁定已运行进程的退出 |
| Minor | 隔离参数和末轮工具范围断言不足。本轮直接检查了成对参数、模拟网关令牌与请求 JSON，两种 CLI 末步均只提供 `finish` | 补测 Codex 忽略用户配置和各禁用选项、Claude 网关变量白名单、末步 `tools` 字段 |

本轮 `npm test -- src/server/llm/__tests__/cli-provider.test.ts src/server/llm/__tests__/config-example.test.ts` 输出 2 files、36 tests passed，退出码 0。`git diff --check d3db7b2e..1c06df8a` 无输出，退出码 0。另用临时脚本观察上述异常路径，复现结果尚未转成仓库内的回归测试。本次仅记录评审，未修复或合并。

### 2026-12-12 首轮评审处置

五项 Important 和两项 Minor 均采纳。复测只用临时 PATH 下的模拟程序、真实 SDK 和模拟数据。未再调用真实模型。

- 问答和解释卡片共用流终态检查。模拟 Claude 输出半段后超时和 Codex 输出前超时时，两处 POST 都发出错误，未保存回答或完成卡片。成功时仍按原流程保存。
- 两秒轮询继续终止长进程。在启动、工具请求交给 SDK 之前和收尾时直接检查取消源。快速取消时只启动一个进程，工具执行零次。启动标记与 PID 检查证实轮询取消后两个模拟进程均已退出。
- 终态后的新回复不再生效，明确标为 commentary 的 Codex 消息不能单独充当结果。测试还直接核对隔离参数、网关变量、末轮工具列表。
- 用量按每次 CLI 终态各记一行，调用数反映实际报告的推理轮数。两步后失败的 Ingest、Query、Fix、Curate 均记录两笔共 28 tokens。Ingest 预算同步扣除 14 + 14。结构重试成功时返回总用量，失败也保留每步记录。没有终态的消耗无法确认。API 的末轮包络判断未调整。
- 并发导入预留和实际消耗必须避免重复占用。真实编排器的单页任务预留 35，首轮扣 14 时曾出现 49/35 的误判。现按本项句柄抵扣，完成两步用量为 28，仍可预留 7。并发测试验证其他页的预留不被退还。
- CLI 结构解析和工具校验失败在内部恢复、分类之后脱敏。复查两种 CLI 的合成标记，任务事件、重试提示和诊断日志均未包含模型的错误原文。

| 命令 | 本轮输出摘要 | 退出码 |
|---|---|---|
| `npm test -- src/app/api/query/__tests__/route.test.ts src/app/api/explain-cards/__tests__/route.test.ts` | 首跑 6 failed，修复后 42 passed | 1 → 0 |
| `npm test -- src/server/llm/__tests__/cli-provider.test.ts` | 首跑 21 failed，修复后 43 passed，追加两个边界用例后纳入全量 | 1 → 0 |
| `npm test -- src/server/llm/__tests__/cli-provider.test.ts src/server/agents/runtime/__tests__/budget.test.ts -t 'commentary\|fanout 的逐步\|逐轮消耗'` | 3 failed → 3 passed | 1 → 0 |
| `npm test` | 449 files, 4378 tests passed | 0 |
| `npx --no-install tsc --noEmit` | 无输出 | 0 |
| `npm run lint` | 既有告警，包括 budget.ts 中未使用的 _actual。新增测试中的未使用参数告警已清理 | 0 |
| `npm run build` | Compiled successfully，43/43 静态页，有多 lockfile 提示 | 0 |
| `git diff --check` | 无输出 | 0 |

### 2026-12-12 独立复审与处置

独立评审范围 `d3db7b2e..cea8a2c3`。两项 Important 已复现并采纳，另一个待证的混用问题经核实也已处理。

- Codex 的 `turn.started` 只能出现在本轮候选消息之前，且至多一次。合成的重复或迟到开始事件原先会执行工具，现拒绝执行。正常一轮和省略开始事件的协议仍可用。
- 真实预算跟踪器在首轮消耗 14、预算 14 时曾启动第二个进程。CLI 现在以实耗判断是否已耗尽，同时保留对超出总预留的保护。实际用量为 14 时，预算 13 和 14 的测试都只启动一个进程。
- 逐节生成器沿用同一个页面子上下文。大纲 API 只报实际消费时，下一节又会遇到 49/35 误判。统一绑定该页预算后，模拟大纲消费 14、三节各消费 5，共 29，结算后仍可预留 6。
- Minor 已按已有行为澄清文档。流中断指没有收到 finish，SDK 明确返回 length 时仍沿用已有处理。
- `npm test -- src/server/llm/__tests__/cli-provider.test.ts -t '轮次开始事件|前一步消耗|fanout 的逐步'` 首轮 3 failed、3 passed（退出 1），修复后 6 passed（退出 0）。`npm test -- src/server/agents/runtime/__tests__/orchestrator.test.ts -t '逐节混用模型'` 首轮 1 failed（退出 1），修复后 1 passed（退出 0）。
- 复审修正后 `npm test` 输出 449 files、4383 tests passed。`npx --no-install tsc --noEmit` 无输出。`npm run lint` 仍有既有文件告警，budget.ts 的未使用参数告警已消除。`npm run build` 输出 Compiled successfully 和 43/43。`git diff --check` 无输出。五项退出码均为 0。

### 2026-12-12 预算边界复核

复核 `cea8a2c3..f501095b` 确认跨轮消息、CLI 单任务预算、混用模型重复预扣与文档问题已处理，新增一项 Important。实际用量等于上限时，API 的新阶段和失败重试仍可启动。并发页 A 用完自己的 60，另 40 已预留给 B 时，A 也可以误用 B 的额度。两类问题均复现并采纳。现由预算跟踪器统一计算未预留额度加本页剩余预留，同时检查总占用。B 释放后，A 可以使用归还的额度。这个检查约束启动下一步，无法预测或硬性限制已发出的单次推理。

`npm test -- src/server/agents/runtime/__tests__/agent-loop.test.ts src/server/agents/runtime/__tests__/budget.test.ts -t '恰好用尽总预算|并发任务已用尽|耗尽本页|用完自己的额度'` 首轮 4 failed（退出 1），修正后 4 passed（退出 0）。`npm test` 输出 449 files、4387 tests passed（退出 0）。

### 2026-12-12 组合 API 失败结算

独立检查 `f501095b..c413cb95` 确认共享预算检查已能拒绝只有其他页额度的调用。另有一项 Important，API 组合调用未提交 finish 且无法恢复正文时，失败响应本身的用量在重试前丢失。现结算该尝试已报告的 totalUsage，缺字段时使用末轮对应字段。finish 入参错误若携带用量也计入。没有用量时不估算，CLI 已按终态结算，不重复扣减。成功 API 继续用末轮用量与末轮输入做网关判断。

`npm test -- src/server/agents/runtime/__tests__/agent-loop.test.ts -t '组合 API 自身失败'` 首跑 2 failed（退出 1），修复后 2 passed（退出 0）。两种情况下 35 个 token 用完即停，不再发起第二次推理。

`npm test` 输出 449 files、4389 tests passed，`npx --no-install tsc --noEmit` 和 `git diff --check` 无输出，`npm run lint` 有既有文件告警，四项退出码均为 0。
