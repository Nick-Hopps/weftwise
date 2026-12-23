import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LLMConfigFileSchema } from '../config-schema';

interface ExampleConfig {
  defaults: Record<string, unknown>;
  tasks: Record<string, Record<string, unknown>>;
}

const example = JSON.parse(
  readFileSync(resolve('llm-config.example.json'), 'utf8'),
) as ExampleConfig;
const jsonSchemaText = readFileSync(resolve('llm-config.schema.json'), 'utf8');

describe('llm-config.example.json', () => {
  it('扩展任务仍按 taskRoute 校验', () => {
    const tasks = JSON.parse(jsonSchemaText).properties.tasks;
    const matching = Object.entries(tasks.patternProperties ?? {}).filter(([key]) => new RegExp(key).test('extra:stage'));
    const validators = matching.length ? matching.map(([, value]) => value) : [tasks.additionalProperties];
    expect(validators).toContainEqual(expect.objectContaining({ $ref: '#/$defs/taskRoute' }));
  });

  it('两份配置示例都提供独立 Codex 身份，终端身份保持独立', () => {
    for (const file of ['llm-config.example.json', 'llm-config.cli.example.json']) {
      const { providers } = LLMConfigFileSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
      expect(providers['weftwise-codex']).toEqual({provider:'codex-cli',auth:'weftwise'});
      expect(providers['local-codex']).toEqual({provider:'codex-cli'});
      expect(providers['local-agy']).toEqual({provider:'antigravity-cli'});
      expect(providers['local-copilot']).toEqual({provider:'github-copilot-cli'});
      expect(providers['local-pi']).toEqual({provider:'pi-cli'});
      expect(providers['local-qwen']).toEqual({provider:'qwen-code'});
      expect(providers['local-opencode']).toEqual({provider:'opencode-cli'});
      expect(providers['local-claude']).toEqual({provider:'claude-code'});
    }
  });

  it('通过运行时 schema，且不残留已废弃的采样参数', () => {
    expect(LLMConfigFileSchema.safeParse(example).success).toBe(true);
    expect(example.tasks.query).not.toHaveProperty('topP');
    expect(example.tasks.query).not.toHaveProperty('presencePenalty');
    expect(example.tasks.query).not.toHaveProperty('frequencyPenalty');
    expect(example.defaults).not.toHaveProperty('temperature');
  });

  it('至少有一个 task 演示 providerOptions —— 示例同时是文档', () => {
    // **刻意不锁定具体 provider 或 task**。上一版断言写死
    // `tasks.query.providerOptions.anthropic`，于是示例的默认供应商一换
    // （anthropic → deepseek，见 d8c79a1b）测试就红——让「示例挑了哪家」去决定
    // 测试红绿是错误的耦合。真正要守的不变量是：`providerOptions` 这个能力
    // 在示例里有活的演示，否则用户根本不知道它存在。
    const demos = Object.entries(example.tasks)
      .filter(([, cfg]) => 'providerOptions' in cfg)
      .map(([key]) => key);
    expect(demos.length, 'llm-config.example.json 里没有任何 providerOptions 演示').toBeGreaterThan(0);
  });

  it('覆盖全部当前 route key 且不声明工具 Profile ID', () => {
    const expected = [
      'query', 'lint', 'merge', 'split', 'curate', 'fix', 'embedding',
      'research:brief', 'research:queries', 'research:triage',
      'ingest:planner', 'ingest:chunk-summarizer', 'ingest:writer', 'ingest:writer-outline',
      'ingest:writer-section', 'ingest:enricher', 'ingest:image', 'ingest:image-check',
      'ingest:verifier', 'ingest:verifier-triage', 'ingest:verifier-apply',
      'reenrich:supplement', 'explain:card',
      'reading-path:summary', 'reading-path:order',
    ];

    expect(new Set(Object.keys(example.tasks))).toEqual(new Set(expected));
    expect(example.tasks).not.toHaveProperty('query:read');
    expect(example.tasks).not.toHaveProperty('fix:links');
    expect(example.tasks).not.toHaveProperty('curate:auto');
  });

  it('reshape 路由已随功能退役', () => {
    expect(example.tasks).not.toHaveProperty('reshape:page');
    expect(jsonSchemaText).not.toContain('"reshape:page"');
  });

  it('编辑器 JSON Schema 接受 adaptive/effort 且不再包含 indexer', () => {
    expect(jsonSchemaText).not.toContain('ingest:indexer');
    expect(jsonSchemaText).toContain('"adaptive"');
    expect(jsonSchemaText).toContain('"effort"');
    expect(jsonSchemaText).toContain('"research:queries"');
    expect(jsonSchemaText).toContain('"ingest:image"');
    expect(jsonSchemaText).toContain('"reading-path:summary"');
    expect(jsonSchemaText).toContain('"reading-path:order"');
  });

  it('编辑器 JSON Schema 声明学习路线预算字段（taskRoute 为 additionalProperties: false）', () => {
    const schema = JSON.parse(jsonSchemaText) as {
      $defs: { taskRoute: { properties: Record<string, unknown> } };
    };
    expect(schema.$defs.taskRoute.properties).toHaveProperty('contextWindow');
    expect(schema.$defs.taskRoute.properties).toHaveProperty('fullRerankLimit');
  });

  it('ingest:verifier-triage 的输出预算能容纳 reasoning 模型的思考量', () => {
    // maxOutputTokens 对 reasoning 模型是「reasoning + 可见内容」的合计上限。实测
    // deepseek-v4-flash 在该 skill 上思考量 2.2k~13.5k（cel-shading 一页就要 13469），
    // 8192 会被思考吃光、可见内容 0 token → generateObject 抛 NoObjectGeneratedError，
    // 整个采集卡死在核查这一步（见 docs/specs/2026-08-18-verifier-triage-output-budget.md）。
    // 刻意只锁 triage 这一条、不遍历全 task：哪个 task 跑 reasoning 模型由用户配置决定，
    // 测试无从判断，写成通用规则只会变成误报源。
    expect(example.tasks['ingest:verifier-triage'].maxTokens).toBeGreaterThanOrEqual(32768);
  });

  it('reading-path:order 按实测给出推理档位与输出预算', () => {
    // 2026-09-28 副本实测（deepseek-flash，见 docs/specs/2026-09-28-reading-path.md 验证记录）：
    // 默认思考 8192 被吃光；关闭思考快 50× 但独立分支乱飘；low 档最稳，单次输出峰值 9745。
    // 16384 在默认 32k 窗口下仍留约 15k 输入预算，不会触发零预算兜底。
    const route = example.tasks['reading-path:order'] as {
      maxTokens: number;
      providerOptions?: { deepseek?: { reasoningEffort?: string } };
    };
    expect(route.maxTokens).toBeGreaterThanOrEqual(16384);
    // 上限同样要锁：示例未配 contextWindow（按 32k 计），maxTokens 过大会让输入预算归零、整条路线退化为按标题排
    expect(route.maxTokens).toBeLessThanOrEqual(16384);
    expect(route.providerOptions?.deepseek?.reasoningEffort).toBe('low');
  });
});

it('个人 CLI 示例让主线文本任务使用 CLI，区分问答和默认路由且不声明多模态服务', () => {
  const config = LLMConfigFileSchema.parse(JSON.parse(readFileSync('llm-config.cli.example.json', 'utf8')));
  const provider = (task: string) => config.providers[config.tasks[task]?.profile ?? config.defaults.profile].provider;
  expect(new Set(Object.values(config.providers).map(p => p.provider))).toEqual(new Set(['codex-cli', 'claude-code', 'antigravity-cli', 'github-copilot-cli', 'pi-cli', 'qwen-code', 'opencode-cli']));
  expect(provider('query')).toBe('codex-cli');
  expect(provider('ingest:writer')).toBe('claude-code');
  expect(Object.keys(config.tasks)).toEqual(['query']);
  for (const task of ['ingest:image', 'ingest:image-check', 'embedding']) expect(config.tasks[task]).toBeUndefined();
});
