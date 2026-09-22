# 多供应商生图：`ingest:image` 支持常见生图模型

日期：2026-09-22 · 状态：已批（2026-09-22） · 前置：`fc5185c9`（gpt-image 切换）

## 目的

让 `ingest:image`（`image.generate` 工具，被 enrich / 卡片例图 / 选区配图三处复用）不再绑死单一供应商。用户只改 `llm-config.json` 的 `profile` + `model` 就能在市面常见生图模型间切换，代码零改动。

## 现状

- 2026-09-22 之前只认 Google Gemini image（`generateText` + `responseModalities: ['IMAGE']`）；之后只认 openai profile（`experimental_generateImage` → `/images/generations`）。两次都是「硬卡一家」。
- 已装 AI SDK provider 的生图能力（零新依赖）：

| profile provider | SDK 入口 | 典型模型 | 备注 |
|---|---|---|---|
| `openai` | `.image(id)` | dall-e-2/3、gpt-image-1/1.5/2/2.5 及中转变体 | gpt-image 需剥 `response_format`（已做） |
| `google` | `.image(id)` | imagen-4.0-{generate,fast,ultra}-001 | 原生支持 aspectRatio |
| `google` | `generateText` + IMAGE 模态 | gemini-2.5-flash-image、gemini-3.x-*-image | 改造前的老路径，需 maxTokens |
| `xai` | `.image(id)` | grok-2-image 系列 | 不支持 size / aspectRatio，只 warning |
| `openai-compatible` | `.imageModel(id)` | 任意兼容 `/images/generations` 的中转 | 复用 gpt-image 剥字段逻辑 |

- `llm-config.json` 进程内缓存，切换 = 改文件 + 重启 worker，与其它 task 一致（决策 2）。

## 决策（盘问结论）

1. **供应商范围**：已装 4 家（openai / google / xai / openai-compatible），不引入 fal / replicate 等新依赖。
2. **切换方式**：改配置文件 + 重启；本轮不做热重载、不做 UI。
3. Google 按**模型 ID 前缀**分派：`imagen-*` 走 `.image()`；其余（`gemini-*`）走 generateText+IMAGE 老路径。两条路径都在 google profile 下，用户只换 model。
4. `aspectRatio` 按供应商映射：openai 映射为三档 size（已做）；google Imagen 原样透传 aspectRatio；Gemini 老路径写进 prompt（原实现）；xai 不传（SDK 只 warning，传了也无用）；openai-compatible 同 openai 的 size 映射（多数中转是 OpenAI 形状）。
5. 非法组合（anthropic / deepseek / mistral / ollama profile）在调用时 fail-fast，错误信息列出支持的四家。不做启动期校验（保持与 embedding 同样的「按需报错」模式）。

## 约束

- 工具对外契约不变：输入 schema、输出 `{type,path,url,alt}`、asset base64/mediaType、usage 回调与 `recordUsage`、abort 传递、8 MiB 上限、PNG/JPEG/WebP 白名单。三个调用方零改动。
- 供应商分派集中在 `provider-factory.ts::getImageModel` + `image-generate.ts` 一个分派函数内，不散落到调用方。
- usage：`generateImage` 路径取 `providerMetadata.<provider>.images[0]`（仅 openai 提供 token 数，其它供应商为空则记 0）；Gemini 老路径取 `result.usage`。
- 四家各一个可直接复制的 `ingest:image` 片段落在 `src/server/llm/CLAUDE.md`「配置文件」段（`llm-config.schema.json` 顶层 `additionalProperties: false`，example json 放不下备选片段）；example json 默认仍指向 openai，四家 profile 已齐。

## 成功标准

- 单测：四家 provider × 路径分派、aspectRatio 映射、非法 profile 报错、Gemini 老路径 providerOptions 注入均有断言；现有 gpt-image 测试不动。
- `npx vitest run` / `tsc --noEmit` / `next lint` 全过。
- 真实冒烟：至少 openai（已有）与另一家可用 key 的供应商各出一张图（google / xai 视本机 key 而定，缺 key 则在 spec 记录未验）。

## 不做

- 新增依赖的供应商；热重载；UI 选模型；多图 `n>1`；图生图 / 编辑接口。

## 验证记录（2026-09-22）

- 单测 / tsc / lint：`npx vitest run` 3658 通过，`tsc --noEmit` 0 错，`next lint` 0 错。
- 真实冒烟（走生产路径 `generateImageAsset`，`aspectRatio: '16:9'`）：

| 供应商 / 模型 | 结果 |
|---|---|
| openai（中转 `103.85.25.158:8080`）`gpt-image-2.5-flare` | ✅ PNG 1.07 MB，usage 60/343，20.7s |
| google `gemini-3.1-flash-image`（generateText+IMAGE 老路径） | ✅ JPEG 342 KB，usage 67/1419，10.8s |
| google `imagen-4.0-fast-generate-001` | ❌ **未验证**：本机 key 的项目未开放任何 Imagen 模型（ListModels 只有 6 个 `gemini-*-image`），端点返回 NOT_FOUND；代码路径只由单测锁参数形状 |
| xai `grok-2-image` | ❌ **未验证**：本机无 `XAI_API_KEY`；只由单测锁参数形状 |
| openai-compatible | ❌ **未验证**：无独立中转可测；与 openai 共用 SDK 请求形状与 fetch 补丁 |

## 评审记录（2026-09-22，干净上下文子代理）

无 Critical / Important。Minor 5 条处置：

- M1 spec「约束」段写 example json 给片段，实际落在 CLAUDE.md → 已改约束措辞。
- M2 Imagen 路径每次调用必产生一条 SDK `unsupported-setting: size` warning：`@ai-sdk/google@2.0.78` 的 Imagen `doGenerate` 给 `size` 默认值后无条件告警，与本项目代码无关、调用侧无法规避，只是日志噪音，**不是 bug**。
- M3 `imagen-` 前缀判定是硬字符串，`models/imagen-…` 全名会被误判成 Gemini 路径 → 已改为 `/(^|\/)imagen-/` 并加断言。
- M4 Gemini 老路径的 aspectRatio 只写进 prompt；`@ai-sdk/google` 语言模型已支持 `providerOptions.google.imageConfig.aspectRatio` → 本轮保持原语义，记为后续项。
- M5 测试标题「无 usage 记 0」与断言层级不符 → 已改标题。
