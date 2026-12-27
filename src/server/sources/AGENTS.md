[根目录](../../../AGENTS.md) > [src](../../) > [server](../) > **sources**

> 一旦本文件夹内的文件解析器、URL 抓取与 SSRF 边界、认证 grant 或持久化契约发生变化，请同步更新本文档。

# `src/server/sources/` — 文件与 URL Source 摄入

## 模块职责

负责将用户上传的文件（md / html / pdf / txt）、网页 URL 引用与主题研究提示词简报解析并持久化为统一的 Source 实体，同时在 Worker 执行 Ingest 时按类型加载正文、执行 SSRF-safe 临时抓取与加密登录态授权。

## 核心约束与边界

- **存储与权威源**：上传文件写入 `vault/raw/<subject>/`（同名不同内容追加 `-v2` 等后缀不覆盖旧版，侧车记录 `originalFilename`），元数据与切块 sidecar 写入 `vault/.llm-wiki/sources/<subject>/*.json`；SQLite `sources` 为可重建缓存。
- **URL 引用边界**：网页仅持久化规范化 URL 与 `kind: 'url'` sidecar，绝不落盘 raw HTML；真正出网只在 Worker 的 `source-loader.ts` 中经 `fetchUrlSource()` 执行，并将有界 `readerText`（≤120K）与展示元数据（`title` / `description`）回写 sidecar 与 SQLite。
- **SSRF 防护（`url-safety.ts` + `url-fetcher.ts`）**：仅允许无 userinfo 的 `http(s)`；逐跳（≤5 跳）DNS 解析校验，要求全部公网或全部已验证系统 Fake-IP 映射，socket 固定连接已验证 IP（HTTPS 保留原 hostname 做 SNI/证书校验）；全链路 10s 超时、5MB 上限、仅 identity 文本响应。
- **加密认证 Grant（`source-auth-grant.ts`）**：401/403 抛出 `UrlAuthenticationRequiredError` 后，Web 将 Cookie/Authorization 以 AES-256-GCM 写入 `dirname(DATABASE_PATH)/source-auth/`（0600 权限，2h 过期），凭证绝不进 vault、sidecar、job params 明文或 job events；仅精确 origin 携带敏感头。
- **清理与回滚**：`source-rollback.ts` 与 `source-dedup-cleanup.ts` 仅对无页面关联、无在途任务且可安全回滚的来源清理文件，并在 git 提交前过滤为已跟踪路径集合。

## 成员清单

### 核心摄入、持久化与加载

| 文件 | 职责 |
|------|------|
| `parser-registry.ts` | 扩展名分发与 `ParsedSource` 契约（`parseSource` / `parseSourceAsync` / `requiresBuffer`） |
| `source-cleaner.ts` | 按来源类型预清洗原始文本（含 PDF 清洗链） |
| `source-chunker.ts` | 结构感知递归切分器与 `countTokens` 计长 |
| `source-store.ts` | `saveRawSource` / `saveUrlSource`、内容去重、sidecar 与展示元数据/`readerText` 读写。`refreshSourcePageLinks` 在 vault 锁内与采集切块更新互斥，按主题内完整关联原子替换 sidecar 的 `linkedPages`。来源文件不可用时向 Saga 报错，保留补写清单 |
| `source-ingest-transaction.ts` | `acquireSubjectWriteLease` 与 `persistSourceAndEnqueueIngest` 原子保存并入队。`persistIngestSnapshots` 按执行轮次批量登记核查快照，事务失败清理新建原件和侧车，保留复用文件 |
| `source-loader.ts` | Worker 侧按 raw / URL / prompt 类型加载正文。继续采集直接校验交给解析器的原始字节，避免排队期间换文件后误用断点 |
| `source-reader.ts` | 单来源预览与页面 Sources 对照共用的有界读取（Markdown/文本 ≤120K，不服务端联网） |
| `preview-version.ts` | 来源预览 512 KiB 字节上限与有序分块版本摘要 |
| `source-presentation.ts` | 展示标题/描述归一化、读取与首段提取（侧栏 Sources 唯一展示源） |
| `prompt-source.ts` | 「主题研究」提示词简报 `kind: 'prompt'` 来源文件名与引用读写 |
| `source-staleness.ts` | `isSourceStale` 统一判定来源缺失或哈希漂移（lint 与 `wiki.inspect` 共用），`matchesSourceHash` 校验原始字节，含带 URL 的旧网页快照 |
| `source-rollback.ts` | URL 取原文失败的原子回滚与孤立来源安全清理。获得写锁后先恢复遗留发布，再删除文件。采集回滚核验发起轮次，在等待文件清理前保存可重抓的来源 ID，并保留其他已取消采集仍依赖的来源。Research 取文还须凭当前候选租约才能回滚其独占的新来源。删源时同步解除候选引用，文件清理被中断也能重取 |
| `source-dedup-cleanup.ts` | 重复 source sidecar 的 vault 清理与启动期对账补偿 |

### URL 安全抓取与认证

| 文件 | 职责 |
|------|------|
| `url-source.ts` | URL 身份规范化、确定性 hash 与历史 sidecar 兼容读取 |
| `url-safety.ts` | URL/DNS/IP 公网与系统 Fake-IP 判定及固定目标 IP 解析 |
| `url-fetcher.ts` | 逐跳 SSRF 校验、IP 固定连接、超时/5MB/content-type 守卫与 exact-origin 凭据注入 |
| `url-ingest.ts` | 批量 URL 校验（≤20）与 `allSettled` 入队编排 |
| `source-auth-grant.ts` | 401/403 URL 短期 AES-256-GCM 凭据 grant 创建、绑定解密与过期清理 |
| `html-safety.ts` | `analyzeHtmlSafety` 检测本地 HTML 中的高危脚本信号（`eval`/`Function`/`document.write`/外链脚本） |

### 格式解析器（`parsers/`）

| 文件 | 职责 |
|------|------|
| `parsers/markdown-parser.ts` | Markdown/MDX 解析（remark + gray-matter 提取首 H1 与纯文本） |
| `parsers/html-parser.ts` | HTML 解析（turndown 转 Markdown + 抽取 title/description 及 OG/Twitter 回退） |
| `parsers/pdf-parser.ts` | PDF 二进制解析（`pdf-parse` 提取文本与 metadata） |
