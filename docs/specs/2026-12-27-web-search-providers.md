# 联网搜索服务选择

## 目的与范围

在设置中单选 Tavily、DeepSeek、Brave Search、Exa、Serper、博查或智谱，为问答、Research 和采集核查提供可追溯的网页证据。保持自动核查、原有审批和引用验证，统一返回标题、网址、摘要。不引入额外模型调用、跨服务重试、自定义地址、图片搜索或新的取文收费项。

## 约束

- 默认仍为 Tavily。每家独立保存密钥，不读取模型配置。旧库的 `webSearchApiKey` 专属 Tavily，新增服务使用带服务标识的独立键。未配置当前服务时沿用关闭行为，结果上限仍为全局 1–10 条，默认 5。问答工具原有 5 条上限不变。
- 设置按次显式保存。工作台 GET、PUT 只显示配置状态，配置更新同一事务提交，密钥写入与对应服务绑定。切换不复制、清除或透露其他密钥。保持原有未指定视图的接口兼容。
- 每次查询只访问所选服务的官方固定地址。搜索结果仅保留有效 HTTP(S) 链接，按服务顺序和用户上限返回。延续取消、超时和上层降级机制。错误不携带请求头、密钥或上游正文。
- 新增服务的采集引用保存链接与摘要。Tavily 来源仍可按需取全文，失败回退摘要。核查到收尾之间切换服务或从断点续传时，不把其他服务的来源交给 Tavily。Research 审批取文流程保持不变。

## 接口依据

| 服务 | 搜索接口与摘要来源 |
|---|---|
| [DeepSeek Search](https://api-docs.deepseek.com/zh-cn/guides/search/) | 官方独立文本搜索，按次计费。用 summary，缺失时读 snippet。关闭 need_content |
| [Tavily](https://docs.tavily.com/documentation/api-reference/endpoint/search) | 保留 basic 搜索的 content 与 [Extract](https://docs.tavily.com/documentation/api-reference/endpoint/extract) |
| [Brave Search](https://api-dashboard.search.brave.com/documentation/services/web-search) | web.results 的纯文本 description |
| [Exa](https://exa.ai/docs/search/quickstart) | 只请求 highlights，拼接摘录 |
| [Serper](https://serper.dev/) | Google organic 的 link 与 snippet，[请求格式交叉核对](https://github.com/langchain-ai/langchain-community/blob/main/libs/community/langchain_community/utilities/google_serper.py) |
| [博查](https://open.bochaai.com/) | data.webPages.value 的 name、url 和 summary，缺失时读 snippet |
| [智谱](https://docs.bigmodel.cn/api-reference/工具-api/网络搜索) | search_std 的 search_result，取 link 与 content |

## 验收

1. 七家逐一验证请求地址、鉴权、查询词、条数、响应映射和无结果行为。验证异常、取消、超时、非网页链接、越界结果和密钥隔离。
2. 临时 SQLite 验证旧库、切换、重选、替换、清空、未配置、错误提交与脱敏。中英文设置可发现服务并正确提交，未保存密钥不会发给其他服务。
3. 核查来源断点保留服务，旧断点按 Tavily 处理。验证摘要、提取与降级，回归问答和研究流程。
4. 跑改前、改后本地检索基线、Vitest、类型与 lint 检查，记录实测范围。无额外授权不使用个人密钥发起计费请求。

## 实现和验证记录

- 以 `628fb634` 为基线。七家均使用独立搜索 API。工作台返回已配置服务名列表和当前配置状态，不返回密钥。工作台更换或移除密钥时附服务名，只有 Tavily 接受旧版不带服务名的密钥更新。未指定视图的历史接口延续原有契约，只含当前服务的密钥。
- 核查在搜索前固定该批请求的配置，引用断点只记服务名。收尾时对旧版和 Tavily 引用再次检查当前服务，其他来源只导入摘要。设置切换会清掉尚未保存的输入，表单已提示先保存。
- `npm test -- --maxWorkers=4 --minWorkers=1` 通过 528 个文件、5,676 项测试，包括七家协议、取消与超时、密钥切换、双语设置、混合引用断点和原有问答、研究、采集链路。
- 用 `node --import tsx` 在临时库调用真实设置路由，逐家写测试密钥并逆序切换，模拟外部 HTTP。7 次查询的主机、密钥归属、工作台脱敏与摘要均符合预期。未用真实供应商密钥验证线上账号、配额、网络时延或结果质量。
- `tsc --noEmit --incremental false`、`npm run lint`、`npm run build` 通过。保留既有未使用变量等警告。构建首次因沙箱无法解析 Google Fonts 域名失败，允许访问字体后复跑通过。
- `npm run eval:retrieval` 使用临时库和 36 页、30 条查询。下表是本地 Wiki 检索回归，未对外部搜索质量评分。

| 路径 | recall@5 前 → 后 | recall@10 前 → 后 | MRR 前 → 后 |
|---|---|---|---|
| FTS | 0.667 → 0.667 | 0.667 → 0.667 | 0.667 → 0.667 |
| 混合 RRF（回退 FTS） | 0.667 → 0.667 | 0.667 → 0.667 | 0.667 → 0.667 |
| 纯向量（独立工作区未配置 embedding） | 未测 | 未测 | 未测 |

本次仅接入已确认的七家服务，六家新增服务均未增加全文抓取。

## 独立评审与修复

独立初评范围为 `628fb634..746d4899`，发现 1 项 Important 和 1 项 Minor，无 Critical。

- **Important，空摘要被计为核查证据。** 用 Exa 空 `highlights` 和 DeepSeek 混合摘要复现，修前分别错误进入 apply 和接受空摘要。核查在统计命中前统一过滤无效网页链接及空白摘要，构建证据、允许引用和保存断点沿用相同结果。没有可用摘录时转自检，保留问答与 Research 的搜索候选。两项测试修前失败，修后通过。
- **Minor，撤销编辑留下旧服务草稿。** 复现切回原服务、删空输入、取消移除后仍固定旧服务的问题。另复现条数改回原值后忽略刷新，以及另一窗口已移除密钥后输入框持续禁用。草稿与保存值一致或移除已完成时，放弃对应的待提交字段。仍有新密钥待保存时保留编辑目标。五项测试修前失败，修后通过。

两处修复联合回归覆盖设置界面和接口、搜索、采集核查、来源收尾、研究与问答，8 个文件、249 项测试通过。

### 第一轮独立复评

`628fb634..aae29728` 复评确认 Important 已解决，无新增 Critical 或 Important。Minor 仍有一种顺序未覆盖。先接收其他窗口的服务变更，再撤销密钥编辑时，表单会把为密钥固定的目标当作主动选择。删空输入、取消移除、外部移除并切换三例均已复现。将主动选择和临时编辑目标分开保存。三例修后通过，另有一例验证保留明确选择的另一家服务。

四进程全量回归中，问答工作台 1 项未在等待期内显示模拟流文本，其余 5,682 项通过。未修改该测试或断言。随后单进程复跑问答和搜索设置两个文件共 45 项通过。
