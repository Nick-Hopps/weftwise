# 模型连接的四项 OAuth 授权

## 目标与范围

Nick 确认保留 ChatGPT 专用 Codex 登录，接通设置里 Google Cloud、OpenRouter、Hugging Face 的授权、验证、断开和文本调用。用户在任务模型里手动选定服务和模型 ID 后才改变路由。保持自动成文、内容校验和 Wiki 工具权限不变，符合项目三项原则。

- 沿用个人本机场景。管理动作要求鉴权、回环地址、同源 JSON 和 CSRF 防护。回调页只清理地址并同源提交，绑定浏览器、服务、来源、一次性 state 和 PKCE S256。用户可取消、拒绝、等待过期和重试。Web 重启后未完成授权失效。
- [Google Web OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) 需要服务端客户端信息及项目，申请 cloud-platform 与离线访问。用 [testIamPermissions](https://docs.cloud.google.com/resource-manager/reference/rest/v1/projects/testIamPermissions) 检查项目预测权限，模型走 [Vertex AI 兼容接口](https://cloud.google.com/vertex-ai/generative-ai/docs/start/openai)。
- [OpenRouter](https://openrouter.ai/docs/guides/overview/auth/oauth) 交换专属 API Key，用当前密钥接口检查。[Hugging Face](https://huggingface.co/docs/hub/oauth) 使用已注册应用、inference-api 授权范围与用户信息接口，模型走 Inference Providers。验证不生成内容，不承诺余额和具体模型能力。
- 凭据加密保存于独立私有目录，Web/Worker 共用，禁止 vault 路径重叠。客户端不接触令牌、密钥和原始异常。到期按需刷新，无法刷新须重新连接。断开只移除本地凭据，明确告知用户需要在服务商处另行撤销。取消和断开后迟到结果不能恢复连接。
- 三种新 profile 限定官方文本端点，禁用自定义请求头和端点。保留原 API、CLI、独立图片、核查和向量设置。无凭据时明确失败，无隐式降级或切换计费方。

## 验收

中英双语支持配置缺失提示、回调地址、连接与重新验证、取消、断开和任务分配。无 CLI 仍可使用云授权。用临时目录和模拟服务检查状态机、凭据边界、刷新并发、SDK 调用、配置热加载和旧路由。执行类型检查、lint、测试、生产构建及浏览器检查。不开通外部应用，不登录真实账户，不发付费调用。

## 实现与验证记录

- 保留 ChatGPT 的 Codex App Server 交互。三家云授权用同一个受保护的模型管理入口和各自的回调地址。授权有效期十分钟，发起登录的浏览器需要保留 HttpOnly 绑定 cookie。拒绝或缺少有效回调参数时不保存凭据，服务商若未返回 state，可在原窗口取消。
- 凭据加密存放在 `<DATABASE_PATH>.oauth/`。每家有独立的 SQLite 文件，私有目录还保存本地密钥。整个目录按敏感信息保护。刷新持有单家写锁，期间断开会告知稍后重试。模型工厂只缓存适配器，按请求读取授权。切换路由时不向云服务发送自定义头或原配置的 providerOptions。
- 复核时发现另一窗口断开后，旧编辑器仍能写入失效服务。回归先得到 HTTP 200，修正后返回 409 notReady，客户端重读授权状态并保留草稿。增加验证默认模型变更不会切换图片、视觉和向量任务的用例。
- `npm test -- --maxWorkers=4 --minWorkers=1` 通过 529 个文件、5669 项。使用临时数据和模拟远端响应，覆盖三家服务的 PKCE、权限验证、拒绝与过期、重放、并发刷新、断开、显式路由保存以及 AI SDK 文本、流式结构化与工具调用。已有 Codex 登录测试通过。
- `npx --no-install tsc --noEmit`、`npm run lint`、`git diff --check` 通过，lint 只有旧文件已有警告。下方记录独立评审与复验。
- `npm run build` 最终通过。第一次沙箱构建因既有 Google Fonts 无法解析失败，联网重跑成功。Next 提示父仓库和 worktree 均有 lockfile。
- 生产构建下用独立 Chromium、临时数据库及模拟供应商页面和网络响应，分别在无登录保护和有测试会话的环境验证三家连接、回调清除查询串、手动验证与断开。开启登录保护后从任务页明确选择 OpenRouter、保存并读回测试模型。中英文在 1320、375、320 像素下核对，无水平溢出。测试服务已停止，测试配置已移出工作区。未验证真实第三方账号、付费请求、Windows 和 Docker。

## 独立评审与处置

初评覆盖 `628fb634..f4d80cb4` 完整差异，未通过。确认 3 项 Important、1 项 Minor。为包含已合入的联网搜索改动，将未推送的任务分支变基至 `ba0898ef`。合并文档和版本号后在同一基线上复现并修正以下问题。

1. Important。HTTP 200 的 SSE 错误原文传入问答和任务。OAuth 模型在 SDK 中间件统一移除供应商异常详情，保留安全的 HTTP 状态、重试和取消语义。测试覆盖文本流、结构化流、无效内容、非流式解析、HTTP 503。
2. Important。另一窗口断开默认 OAuth 后取消任务单独配置，原先仍返回 200。改为按编辑后的目标检查，返回 409 notReady，保留配置和草稿，恢复连接后可重新取消。原任务可继续选择其他可用模型。
3. Important。双连接实测读锁与令牌轮换提交重叠时原先返回 500。现在原事务限时重试 COMMIT，读锁释放后可读到轮换值，且只发送一次刷新请求。
4. Minor。本地密钥丢失而授权记录尚在时，原先隐藏了断开按钮。现在对安全目录下无法解密的记录提示恢复密钥或确认断开再重连。路径不安全、与 vault 重叠等错误不开放操作。

### 第一次复评

完整复评 `ba0898ef..f220bb7e`，未通过。此前定向回归 36 项、全量 529 文件 5708 项、类型检查、lint 和生产构建通过。模拟登录的 Chromium 另验了另一窗口断开默认账号后，取消单独配置返回 409，已保存模型及未保存草稿均保留。新发现的 2 项 Important 和 1 项 Minor 均先用回归复现。

1. [OpenRouter 流式错误](https://openrouter.ai/docs/api_reference/streaming) 可同时有 error 和 choices，兼容 SDK 解析后丢失报错并将结束原因归入 unknown。现仅在适配层检查原始帧，明确错误后阻止后续内容和工具调用。覆盖空回答、未完成文本、合法 JSON 后出现错误、单独的错误结束原因、非流式异常及正常用量尾帧。
2. 显式空串的 VAULT_PATH 被误当成未设置，导致凭据目录检查与实际 vault 不一致。VAULT_PATH 与 DATABASE_PATH 改为只在未定义时取默认值，测试确认空串和显式重叠均拒绝读写，未创建目录。
3. Minor。刷新端点返回 HTTP 400 invalid_grant 后仍可新分配任务。改为在刷新事务内清掉失效令牌、保留需重连的过期记录，禁止新分配和重复换发。5xx 等暂时故障继续允许重试。

### 第二次复评

完整复评 `ba0898ef..4380ec79`，前七项原问题已处理，新发现 2 项 Important 和 1 项 Minor，未通过。此版模型相关 91 项、类型检查、lint 和生产构建通过。并行运行全量与构建时，既有 Codex 注销超时测试未读到 logout.pid，5710 项通过、1 项失败，保持原始时限和断言单独运行 model-auth 全部 19 项通过。

1. SDK 未收到明确结束信号时合成 finish/unknown。模拟普通 JSON 错误、半截文本和完整 JSON 后断流。只接受 stop 或 tool-calls 正常终态，其他结束原因按失败处理。
2. SDK 收到工具参数可能立即执行并续步，即使随后出现错误。回归先观察到工具执行一次。现云模型暂存本步工具事件至正常结束，失败和提前断流时只有一次模型请求且无工具执行。正常工具执行一次并完成后续请求。
3. Minor。重开设置时一次网络失败就中断轮询。现在保留登录状态并退避重试，定时器测试覆盖恢复连接和过期，原有取消仍可用。三项修复的授权和组件回归 43 项及类型检查均通过。

### 与模型 API 设置集成

本地 main 新增模型 API 设置后，将当前任务变基至 `7638a8e8`。保留 API 表单、密钥管理、保存冲突处理和两套凭据目录隔离。修复合并后 API 面板误把 OAuth 候选计入手写配置的问题。增加 API 与 OAuth 并用时的界面分类、旧请求头保护、凭据隔离、切回默认模型回归。首次并行定向复验时 Codex 的三项握手测试超时，后续两项报告 busy，注销测试未读到 PID，串行复验不改变断言或时限。
