# Plan：多供应商生图

spec：`docs/specs/2026-09-22-multi-provider-image-generation.md` · 分支 `feat/multi-provider-image`（worktree）

每个任务：先写失败测试 → 实现 → 该文件测试绿。任务间可独立评审。

## T1 `getImageModel` 扩到四家

- 文件：`src/server/llm/provider-factory.ts`、`__tests__/image-model-factory.test.ts`
- `getImageModel(route)` 按 `provider.provider` 分派：`openai` → `.image()`（带剥字段 fetch）；`google` → `.image()`；`xai` → `.image()`；`openai-compatible` → `.imageModel()`（同样带剥字段 fetch，只对 `gpt-image-*` 生效）；其它抛 `LLMProviderError`，信息列出四家。
- 测试：四家各返回 `modelId` 正确的模型；deepseek/anthropic 报错文案含四家名。

## T2 生图分派：`generateImage` 路径 vs Gemini 老路径

- 文件：`src/server/agents/tools/builtin/image-generate.ts`、`__tests__/image-generate.test.ts`
- 新增纯函数 `resolveImageBackend(route)` → `'image-model' | 'gemini-text'`：google 且 model 不以 `imagen-` 开头 → `gemini-text`；四家其它情况 → `image-model`；其余 provider → 抛错（信息同 T1）。
- `gemini-text` 分支恢复改造前实现（`generateText` + `responseModalities: ['IMAGE']`，aspectRatio 写进 prompt，usage 取 `result.usage`）。
- `image-model` 分支：新增 `imageSizing(provider, aspectRatio)` → `{ size?, aspectRatio? }`：openai / openai-compatible → size 三档；google → `aspectRatio` 原样；xai → 两者都不传。
- 测试：每家一条断言调用参数；Gemini 老路径断言 providerOptions 注入与 prompt 含比例；非法 provider 报错。

## T3 示例配置与文档

- `llm-config.example.json`：`providers` 补 `xai-image-default`（复用 `XAI_API_KEY`）与 `custom-image-compatible` 示例；`ingest:image` 保持 openai，旁边用 `_alternatives` 之类 schema 允许的方式列另外三家片段——先确认 schema 是否允许额外 key，不允许则写进 `src/server/llm/CLAUDE.md` 的配置示例段。
- `llm-config.schema.json` 描述更新；`src/server/llm/CLAUDE.md` / `src/server/agents/CLAUDE.md` 变更记录 + task 表；`config-example.test.ts` 若校验 providers 全部被引用则同步。

## T4 验证与收口

- `npx vitest run` / `tsc` / `next lint`。
- 真实冒烟：openai（已有）；本机若有 `GOOGLE_API_KEY` / `XAI_API_KEY` 则各打一次低成本请求，结果记进 spec。
- 干净上下文子代理评审（只给 spec + diff）→ Critical/Important 修复 → `--no-ff` 合并 → 合并结果重跑全量验证。
