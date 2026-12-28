[根目录](../../AGENTS.md) > [src](../) > **server**

> 一旦本文件夹内的子模块划分、启动链路或共享服务端基础设施发生变化，请同步更新本文档。

# `src/server/` — 后端业务逻辑总入口

## 模块职责

承载全应用的 `server-only` 业务逻辑，纵向分层为服务编排、多 Agent 运行时、LLM 抽象、Vault Saga 事务、原始资料摄入、异步任务队列与 SQLite 数据访问层。**客户端代码一律不得直接 import 本目录下的文件。**

## 核心约束与边界

- **进程分工**：Web（Next.js Route Handler）处理同步页面/状态写入、流式 Query/解释卡片以及后台任务入队；独立 Worker（`worker-entry.ts`）轮询 `jobs` 表执行长任务，Web 进程不启动 worker 轮询。
- **Worker 启动序列**：加载 `.env`/`.env.local` → 读取 `llm-config.json`（文件尚不存在则等待页面首次配置，非法配置仍报错退出）→ 初始化 SQLite（WAL + `foreign_keys=ON` + `busy_timeout=5000`）→ 零 project 时兜底建 `general` → FTS 空索引自愈 → 回收过期租约（跳过已登记发布的采集） → 持 vault 锁恢复中断维护与 pending operations（`[cs:<id>]` 前滚/回滚/告警）→ 清理重复 source sidecar → 为各主题入队 `embed-index` 自愈并检查有正文的存量主题是否需要补空描述 → 引导内置 skills/tools 注册表 → 启动轮询与 30s drain 优雅关停。
- **Vault 并发保护**。进程内互斥队列和跨进程文件锁（`wiki/vault-mutex.ts`）串行保护 vault/git 提交。普通写者取得锁后先恢复未决发布，避免夹带前一个进程的暂存文件。Worker 按 `ingestConcurrency` 批量领取采集并及时补位，非采集任务独占执行。采集内部按页共享子智能体上限。已批准的 Research 原文抓取复用采集并发数，逐个核对候选租约。同主题同页在规划后登记写作次序，提交时锁内复核正文、索引和日志。元页输入变动只重组元页，正文冲突停止任务。运行中检测到发布中断的采集，即便所有名额都在等待，也会尝试持锁恢复。
- **Subject 唯一真实源**：工作区 API 必须经 `middleware/subject.ts::resolveSubjectFromRequest` 解析主题；缺省兜底走只读 `subjectsRepo.getFallbackSubject()`。
- **恢复边界**：`db:rebuild` 仅从 vault 恢复页面、链接、FTS 与来源关联；阅读进度、会话、设置、证据、高亮与未并入解释卡片以 DB 为主存。

## 成员清单

### 顶层入口与运行时

| 文件 | 职责 |
|------|------|
| `worker-entry.ts` | 独立 Worker 进程入口：DB/vault 初始化、崩溃恢复、handler 注册与轮询关停 |
| `worker-runtime.ts` | Worker 进程级 `skillRegistry` / `toolRegistry` 单例访问器 |
| `logging.ts` | 服务端统一日志 facade（`createLogger(module)`，带模块前缀） |

### 带独立文档的核心子模块

| 目录 | 职责 | 文档 |
|------|------|------|
| `agents/` | Multi-agent 流水线运行时、Skill 播种与 29 个 builtin 工具治理 | [AGENTS.md](./agents/AGENTS.md) |
| `db/` | Drizzle schema、SQLite 单例、FTS5 与 20 个领域 repository | [AGENTS.md](./db/AGENTS.md) |
| `jobs/` | SQLite 任务队列、Worker 并发调度、租约心跳与 SSE 事件流 | [AGENTS.md](./jobs/AGENTS.md) |
| `llm/` | 18 种供应商抽象（含本机 CLI 与云 OAuth）、任务路由与全部 Prompt/Schema | [AGENTS.md](./llm/AGENTS.md) |
| `services/` | Worker job handlers、审批状态机、Health/Research 编排与同步写入服务 | [AGENTS.md](./services/AGENTS.md) |
| `sources/` | 文件严格解码、结构化取文、URL 有界阅读与全文采集、SSRF-safe 抓取与加密认证 grant | [AGENTS.md](./sources/AGENTS.md) |
| `wiki/` | Saga 事务核心、wikilink 单一真实源、编辑版本、窄写内核与重建恢复 | [AGENTS.md](./wiki/AGENTS.md) |

### 轻量功能子模块

| 文件 | 职责 |
|------|------|
| `config/env.ts` | Zod 校验 `VAULT_PATH` / `DATABASE_PATH` / `WIKI_API_KEY` 与 `vaultPath()` |
| `config/private-paths.ts` | 规范化凭据目录，确定独立模型解密密钥位置，阻止与 vault 重叠 |
| `config/codex-home.ts` | Web/Worker 共用的 Codex 与云模型凭据目录及 vault 重叠安全检查。路径与 env.ts 同步，仅未设置时使用默认值，显式空串解析为当前目录 |
| `eval/comprehensibility-metrics.ts` | 可理解性五维 rubric 聚合与前后对比纯函数 |
| `git/git-service.ts` | simple-git 封装：vault 初始化、提交、diff、历史日志、标记提交查找与按变更路径回滚。`findCommitWithMarker` 只有查询成功且无匹配才返回 `null`，历史查询失败向上抛错。额外暂存的来源只撤销暂存，不还原原件和元数据。初始化及全量暂存前检查 Codex 目录和模型解密密钥不在 vault 中。来源清理用 `commitRemovedSourceFiles` 在写事务内同步提交明确列出的跟踪文件，保留其他暂存内容 |
| `git/vault-runtime-excludes.ts` | 维护 repo-local `.git/info/exclude`，排除 `.llm-wiki/maintenance/` 临时目录 |
| `middleware/auth.ts` | `requireAuth`（Bearer / cookie / SSE query）、`requireCsrf` 与回环 Host 校验 |
| `middleware/subject.ts` | `resolveSubjectFromRequest` 服务端主题解析单一真实源 |
| `middleware/user.ts` | 单租户占位用户标识（`LOCAL_USER_ID` / `resolveUserId`） |
| `profile/difficulty.ts` | 从 `page_evidence` 读时派生概念后验难度（只升不降，不写回先验表） |
| `profile/difficulty-io.ts` | 组合 planner 先验与证据后验，输出页面难点表（`buildPageDifficulties`） |
| `profile/mastery.ts` | 从 `page_evidence` 读时派生逐页掌握度与到期复习时间的纯函数 |
| `profile/mastery-io.ts` | 单页/全主题掌握度与到期复习清单的 DB 读取适配 |
| `profile/mastery-report.ts` | 掌握度与自评练习报告聚合（`summarizeMasteryReport`，按题干指纹与 24h 归组） |
| `profile/subject-reader-context.ts` | 按本地用户和主题 ID 读取独立的讲解起点，缺省为空，不读取主题描述 |
| `profile/style.ts` | 读者背景风格偏好 schema 与默认值（`StylePrefsSchema`） |
| `reading-path/body-version.ts` | 正文换行归一版本（阅读进度用）与原始指纹 `selectionVersion`（选区锚点用） |
| `reading-path/capacity.ts` | 学习路线整体重排容量估算（`contextWindow` / `maxTokens` / `fullRerankLimit`） |
| `reading-path/connections.ts` | 从正文标注与学习路线派生页面先修/背景连接 |
| `reading-path/footer.ts` | 派生文末学习路线前后篇与去重关联推荐 |
| `reading-path/order.ts` | 确定性修剪、补齐与插入，保证学习路线恒为有效页面的完整排列 |
| `reading-path/progress.ts` | 阅读进度读写、版本冲突检查、最远进度合并与正文差异对比 |
| `reading-path/sort.ts` | `sortByReadingPath` 软顺序排列页面（缺省按标题追加末尾） |
| `reading-path/store.ts` | 读写 `vault/.llm-wiki/reading-path/<subject>/order.json` 与 Saga entry 构造 |
| `search/eval-metrics.ts` | 检索基线评估纯函数（`recallAtK` / `reciprocalRank` / `summarizeEval`） |
| `search/hybrid-retrieval.ts` | FTS5 + 向量 RRF 混合排序。未配置 embedding 或服务出错时回退纯 FTS。采集停止时阻止新的向量请求并上抛停止原因 |
| `search/semantic-search.ts` | 按当前模型做 subject 内向量 topK cosine 检索 |
| `search/vector-math.ts` | Float32 Buffer 编解码、cosine 相似度与 RRF 融合纯函数 |
| `search/web-search.ts` | 实时读取所选搜索服务，统一 HTTP 超时与取消，按批次固定核查服务，只有 Tavily 可提取正文 |
| `search/web-search-accounts.ts` | 按官方地址匹配 DeepSeek、智谱本地模型连接，调用 `profileApiKey` 获取页面加密保存或环境变量提供的密钥并去重。搜索执行与工作台共用同一解析规则，单账号自动复用，多账号手选，手选账号失效后暂停。只传 API key 给对应搜索服务 |
| `search/web-search-providers.ts` | Tavily、DeepSeek 官方 Search、Brave、Exa、Serper、博查、智谱的固定接口、鉴权和网页结果映射，遵守全局条数上限 |
| `subjects/subject-archive-core.ts` | Subject ZIP 归档的 manifest 校验（含可选的自动描述来源标记）、路径安全检查与打包/解包纯逻辑 |
| `subjects/subject-archive.ts` | 持 vault 锁执行 Subject ZIP 导出与先恢复未决发布的事务性导入（含按原始行界归一 Wiki 正文的数学定界符，保留 YAML / YML 页头与代码、失败补偿及成功后按需补空描述）。侧车完整往返，网页的 SQLite 元数据恢复与索引重建共用过滤规则 |
