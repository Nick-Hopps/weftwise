import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AgentContext, SkillTemplate } from '../../types';

const mocks = vi.hoisted(() => ({
  recordUsage: vi.fn(() => true),
  streamObject: vi.fn(),
  streamText: vi.fn(),
  // 默认 undefined＝改动前行为；断言注入的用例各自 mockReturnValue 哨兵值。
  withProviderDefaults: vi.fn(() => undefined as unknown),
  tool: vi.fn((definition) => definition),
  // 可实例化的 InvalidToolInputError 替身：isInstance 走 instanceof，
  // 让组合路径的「finish 入参校验失败」分支在测试里能被识别（带 toolName）。
  InvalidToolInputError: class extends Error {
    toolName?: string;
    toolArgs?: unknown;
    constructor(opts: { toolName?: string; toolArgs?: unknown } = {}) {
      super(`Invalid arguments for tool ${opts.toolName}`);
      this.toolName = opts.toolName;
      this.toolArgs = opts.toolArgs;
    }
    static isInstance(err: unknown): boolean {
      return err instanceof this;
    }
  },
  // 可实例化的 NoObjectGeneratedError 替身：isInstance 走 instanceof，供 schema 重试门限识别。
  NoObjectGeneratedError: class extends Error {
    text?: string;
    usage?: unknown;
    finishReason?: string;
    cause?: unknown;
    constructor(opts: { message?: string; text?: string; usage?: unknown; finishReason?: string; cause?: unknown } = {}) {
      super(opts.message ?? 'No object generated: could not parse the response.');
      this.text = opts.text;
      this.usage = opts.usage;
      this.finishReason = opts.finishReason;
      this.cause = opts.cause;
    }
    static isInstance(err: unknown): boolean {
      return err instanceof this;
    }
  },
  resolveTask: vi.fn(() => ({
    task: 'skill:writer',
    profileName: 'test',
    provider: { provider: 'ollama', baseURL: 'http://localhost:11434' },
    model: 'test-model',
    logLabel: 'test-model',
    maxTokens: 1000,
    temperature: 0,
    timeoutMs: 30_000,
  })),
  resolveModel: vi.fn(() => ({ id: 'test-model' })),
  getAgentTaskRouterMode: vi.fn(() => 'frontmatter-override'),
}));

vi.mock('ai', async importOriginal => ({
  wrapLanguageModel: (await importOriginal<typeof import('ai')>()).wrapLanguageModel,
  streamObject: mocks.streamObject,
  streamText: mocks.streamText,
  tool: mocks.tool,
  InvalidToolInputError: mocks.InvalidToolInputError,
  NoObjectGeneratedError: mocks.NoObjectGeneratedError,
  stepCountIs: (n: number) => ({ stepCount: n }),
}));

vi.mock('../../../llm/task-router', () => ({
  resolveTask: mocks.resolveTask,
}));

vi.mock('../../../llm/provider-registry', () => ({
  resolveModel: mocks.resolveModel,
  withProviderDefaults: mocks.withProviderDefaults,
  schemaRetrySystemPrompt: (system: string, detail?: string) => `${system}\n=== STRUCTURED OUTPUT RETRY ===\n${detail ?? ''}`,
}));

vi.mock('../../../db/repos/settings-repo', () => ({
  getAgentTaskRouterMode: mocks.getAgentTaskRouterMode,
}));
vi.mock('../../../db/repos/usage-repo', () => ({ recordUsage: mocks.recordUsage }));

import { runAgentLoop, readCacheHitTokens, inputLabel, currentPageSlugForSkill, summarizeGenerationError, repairToolCallArgs, skillTaskKey } from '../agent-loop';
import { BudgetExceededError, createBudgetTracker, withReservation } from '../budget';
import { AgentCancelled } from '../errors';
import { streamTextResultStub, streamObjectResultStub } from '../../../llm/__tests__/stream-stubs.helper';

describe('repairToolCallArgs', () => {
  it('剥离合法 JSON 后的尾随字符（DeepSeek 典型多吐一个 }）', () => {
    // 真实复现：模型工具参数在完整 JSON 后多了一个 }
    expect(repairToolCallArgs('{"entries":[{"action":"create","path":"a.md","content":"x"}],"summary":"s"}}'))
      .toBe('{"entries":[{"action":"create","path":"a.md","content":"x"}],"summary":"s"}');
  });
  it('剥离 JSON 前的前导垃圾', () => {
    expect(repairToolCallArgs('oops {"a":1}')).toBe('{"a":1}');
  });
  it('已是干净 JSON 时返回 null（避免无意义重试 / schema 级错误不误修）', () => {
    expect(repairToolCallArgs('{"a":1}')).toBeNull();
  });
  it('完全不含 JSON 时返回 null', () => {
    expect(repairToolCallArgs('garbage')).toBeNull();
  });
  it('提取出的第一个配平块本身非合法 JSON 时返回 null', () => {
    expect(repairToolCallArgs('{not json}')).toBeNull();
  });
});

describe('skillTaskKey', () => {
  it('把 skill id 首个连字符换成冒号得到 <pipeline>:<stage>', () => {
    expect(skillTaskKey('ingest-planner')).toBe('ingest:planner');
    expect(skillTaskKey('ingest-writer')).toBe('ingest:writer');
    expect(skillTaskKey('ingest-verifier-triage')).toBe('ingest:verifier-triage');
    expect(skillTaskKey('ingest-chunk-summarizer')).toBe('ingest:chunk-summarizer');
  });
  it('无连字符 id 原样返回', () => {
    expect(skillTaskKey('planner')).toBe('planner');
  });
});

describe('inputLabel', () => {
  it('从输入取页面/块标识（slug > path > id > key > title）', () => {
    expect(inputLabel({ slug: 'linear-maps', title: 'x' })).toBe('linear-maps');
    expect(inputLabel({ id: 'c12', heading: '' })).toBe('c12');
    expect(inputLabel({ title: 'Only Title' })).toBe('Only Title');
    expect(inputLabel({})).toBeUndefined();
    expect(inputLabel(null)).toBeUndefined();
  });

  it('只给 enricher 注入当前页面 slug，并保留 Unicode', () => {
    expect(currentPageSlugForSkill('ingest-enricher', { slug: '3d图形学基础' })).toBe('3d图形学基础');
    expect(currentPageSlugForSkill('ingest-writer', { slug: '3d图形学基础' })).toBeUndefined();
    expect(currentPageSlugForSkill('ingest-enricher', { title: '无 slug' })).toBeUndefined();
  });
});

describe('summarizeGenerationError', () => {
  it('提取 finishReason / 原始文本 / zod 校验问题路径', () => {
    const zodErr = { issues: [{ path: ['entry', 'action'], message: 'Invalid enum value' }] };
    const err = Object.assign(new Error('No object generated: response did not match schema.'), {
      finishReason: 'stop',
      text: '{"action":"create","path":"wiki/general/x.md"}', // 缺 entry 包裹
      cause: Object.assign(new Error('Type validation failed'), { cause: zodErr }),
    });
    const s = summarizeGenerationError(err);
    expect(s.finishReason).toBe('stop');
    expect(s.rawText).toContain('"action":"create"');
    expect(s.detail).toContain('entry.action');
    expect(s.detail).toContain('Invalid enum value');
  });
  it('截断超长原始文本到 ~800 字符', () => {
    const s = summarizeGenerationError({ text: 'x'.repeat(2000) });
    expect(s.rawText!.length).toBeLessThanOrEqual(801);
  });
  it('非对象返回空摘要', () => {
    expect(summarizeGenerationError(null)).toEqual({});
  });
});

describe('readCacheHitTokens', () => {
  it('提取 DeepSeek / OpenAI / Anthropic 各自的缓存命中字段', () => {
    expect(readCacheHitTokens({ deepseek: { promptCacheHitTokens: 1856, promptCacheMissTokens: 5 } })).toBe(1856);
    expect(readCacheHitTokens({ openai: { cachedPromptTokens: 1024 } })).toBe(1024);
    expect(readCacheHitTokens({ anthropic: { cacheReadInputTokens: 512 } })).toBe(512);
  });
  it('无缓存元数据时返回 0', () => {
    expect(readCacheHitTokens(undefined)).toBe(0);
    expect(readCacheHitTokens(null)).toBe(0);
    expect(readCacheHitTokens({})).toBe(0);
    expect(readCacheHitTokens({ deepseek: {} })).toBe(0);
  });
});

function ctxStub(): AgentContext {
  return {
    job: { id: 'j' } as AgentContext['job'],
    subject: { id: 's1', slug: 'general' } as AgentContext['subject'],
    emit: vi.fn(),
    budget: { chargeTokens: vi.fn(), assertWithin: vi.fn(), tokensUsed: 0, reserve: vi.fn(), settle: vi.fn() },
    overlay: { snapshot: vi.fn(), readPage: vi.fn(), search: vi.fn(), putEntries: vi.fn() } as unknown as AgentContext['overlay'],
    toolRegistry: { register: vi.fn(), resolve: vi.fn(() => []), get: vi.fn() },
    skillRegistry: { get: vi.fn(), list: vi.fn(() => []), degraded: vi.fn(() => []) },
    rootRunId: 'r0',
    parentRunId: null,
    cancelled: () => false,
    committed: { value: false },
    pending: { entries: [] },
    chunkStore: new Map(),
    budgetSnapshot: { maxSteps: 25, maxTokensPerJob: 500_000, maxParallelSubAgents: 2 },
  } as AgentContext;
}

function toolDefStub(name: string): import('../../types').ToolDef {
  return {
    name,
    source: 'builtin',
    description: name,
    inputSchema: z.object({}),
    outputSchema: z.unknown(),
    sideEffect: 'none',
    handler: vi.fn(async () => ({})),
  } as unknown as import('../../types').ToolDef;
}

// 无 outputSchema 的 ingest skill → agent-loop 使用 generateText + 只读工具。
const reviewerSkill = (): SkillTemplate => ({
  id: 'ingest-writer',
  name: 'Ingest Reader',
  description: 'Reads related pages',
  version: 1,
  tools: ['wiki.read', 'wiki.search'],
  canDispatch: [],
  systemPrompt: 'Read related pages.',
});

const writerSkill = (): SkillTemplate => ({
  id: 'ingest-writer',
  name: 'Ingest Writer',
  description: 'Writes pages',
  version: 1,
  tools: [],
  canDispatch: [],
  systemPrompt: 'Return the requested entry.',
  outputSchema: z.object({
    entry: z.object({
      action: z.enum(['create', 'update']),
      path: z.string(),
      content: z.string(),
    }),
  }),
});

describe('runAgentLoop structured output recovery', () => {
  // AI SDK 4 `NoObjectGeneratedError` exposes the raw model text on `err.text`
  // (NOT `responseText`). Tests must mock the real property name.
  it('recovers when a generated object field is returned as a JSON string', async () => {
    mocks.streamObject.mockReset();
    mocks.streamObject.mockReturnValueOnce(streamObjectResultStub({
      rejectWith: Object.assign(
        new Error('No object generated: response did not match schema.'),
        {
          text: JSON.stringify({
            entry: JSON.stringify({
              action: 'create',
              path: 'wiki/general/javascript-fundamentals.md',
              content: '---\ntitle: JavaScript\n---\n',
            }),
          }),
          usage: { inputTokens: 10, outputTokens: 20 },
        },
      ),
    }));

    const ctx = ctxStub();
    const result = await runAgentLoop({
      skill: writerSkill(),
      ctx,
      input: { slug: 'javascript-fundamentals', subjectSlug: 'general' },
    });

    expect(result.output).toEqual({
      entry: {
        action: 'create',
        path: 'wiki/general/javascript-fundamentals.md',
        content: '---\ntitle: JavaScript\n---\n',
      },
    });
    expect(ctx.budget.chargeTokens).toHaveBeenCalledWith(30);
    expect(ctx.emit).toHaveBeenCalledWith(
      'agent:step',
      'Ingest Writer recovered structured output',
      expect.objectContaining({ kind: 'structured-output-recovery' }),
    );
  });

  // The reported symptom: model wraps valid JSON in a ```json fence, so the AI SDK
  // raises "could not parse the response." The recovery must extract the embedded JSON.
  it('recovers when the model wraps JSON in a markdown code fence', async () => {
    mocks.streamObject.mockReset();
    const innerObject = {
      entry: {
        action: 'create',
        path: 'wiki/general/typescript.md',
        content: '---\ntitle: TypeScript\n---\n',
      },
    };
    mocks.streamObject.mockReturnValueOnce(streamObjectResultStub({
      rejectWith: Object.assign(
        new Error('No object generated: could not parse the response.'),
        {
          text: 'Here is the entry:\n```json\n' + JSON.stringify(innerObject) + '\n```',
          usage: { inputTokens: 5, outputTokens: 15 },
        },
      ),
    }));

    const ctx = ctxStub();
    const result = await runAgentLoop({
      skill: writerSkill(),
      ctx,
      input: { slug: 'typescript', subjectSlug: 'general' },
    });

    expect(result.output).toEqual(innerObject);
    expect(ctx.budget.chargeTokens).toHaveBeenCalledWith(20);
    expect(ctx.emit).toHaveBeenCalledWith(
      'agent:step',
      'Ingest Writer recovered structured output',
      expect.objectContaining({ kind: 'structured-output-recovery' }),
    );
  });
});

describe('runAgentLoop provider tool-name sanitization', () => {
  // Provider APIs (OpenAI / DeepSeek / ...) require tool names to match
  // ^[a-zA-Z0-9_-]{1,64}$. Internal tool names use dots for namespacing
  // (`vault.read`), which the provider rejects with
  // "Invalid 'tools[0].function.name': string does not match pattern."
  it('sanitizes dotted tool names before passing them to streamText', async () => {
    mocks.streamText.mockReset();
    mocks.streamText.mockReturnValueOnce(streamTextResultStub({
      text: 'done',
      usage: { inputTokens: 1, outputTokens: 2 },
    }));

    const ctx = ctxStub();
    (ctx.toolRegistry.resolve as ReturnType<typeof vi.fn>).mockReturnValue([
      toolDefStub('wiki.read'),
      toolDefStub('wiki.search'),
    ]);

    await runAgentLoop({ skill: reviewerSkill(), ctx, input: {} });

    expect(mocks.streamText).toHaveBeenCalledTimes(1);
    const arg = mocks.streamText.mock.calls[0][0] as { tools: Record<string, unknown> };
    const names = Object.keys(arg.tools);
    expect(names).toEqual(['wiki_read', 'wiki_search']);
    for (const n of names) {
      expect(n).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    }
  });
});

describe('runAgentLoop 流式错误透传', () => {
  it('流内网关错误（524 error part）原样上抛，供 worker isRetryableError 判定', async () => {
    mocks.streamText.mockReset();
    const boom = Object.assign(new Error('bad response status code 524'), { statusCode: 524 });
    mocks.streamText.mockReturnValueOnce(streamTextResultStub({ error: boom }));

    const ctx = ctxStub();
    (ctx.toolRegistry.resolve as ReturnType<typeof vi.fn>).mockReturnValue([toolDefStub('wiki.read')]);
    await expect(runAgentLoop({ skill: reviewerSkill(), ctx, input: {} })).rejects.toBe(boom);
  });
});

describe('runAgentLoop 失败诊断日志', () => {
  it('结构化输出失败时 emit agent:error（skillId/label/finishReason/原始文本）并仍上抛', async () => {
    mocks.streamObject.mockReset();
    mocks.streamObject.mockReturnValueOnce(streamObjectResultStub({
      rejectWith: Object.assign(
        new Error('No object generated: response did not match schema.'),
        { finishReason: 'stop', text: '{"action":"create"}', usage: { inputTokens: 1, outputTokens: 2 } },
      ),
    }));
    const ctx = ctxStub();
    await expect(runAgentLoop({ skill: writerSkill(), ctx, input: { slug: 'linear-maps' } })).rejects.toThrow();
    expect(ctx.emit).toHaveBeenCalledWith(
      'agent:error',
      expect.stringContaining('linear-maps'),
      expect.objectContaining({
        skillId: 'ingest-writer',
        label: 'linear-maps',
        finishReason: 'stop',
        rawText: expect.stringContaining('action'),
      }),
    );
  });
});

describe('runAgentLoop cache-hit telemetry', () => {
  it('把 providerMetadata 的缓存命中透出到 agent:step(final) 与返回值', async () => {
    mocks.streamObject.mockReset();
    mocks.streamObject.mockReturnValueOnce(streamObjectResultStub({
      object: { entry: { action: 'create', path: 'wiki/general/x.md', content: '' } },
      usage: { inputTokens: 1861, outputTokens: 40 },
      providerMetadata: { deepseek: { promptCacheHitTokens: 1856, promptCacheMissTokens: 5 } },
    }));
    const ctx = ctxStub();
    const result = await runAgentLoop({ skill: writerSkill(), ctx, input: { slug: 'x', subjectSlug: 'general' } });
    expect(result.cacheHitTokens).toBe(1856);
    expect(ctx.emit).toHaveBeenCalledWith(
      'agent:step',
      expect.stringContaining('final output'),
      expect.objectContaining({ kind: 'final', tokensIn: 1861, cacheHitTokens: 1856 }),
    );
  });
});

describe('runAgentLoop budget propagation', () => {
  it('本页前一阶段恰好用尽总预算时，下一阶段 API 不启动', async () => {
    const ctx = ctxStub();
    const tracker = createBudgetTracker({ ...ctx.budgetSnapshot, maxTokensPerJob: 35 });
    ctx.budget = withReservation(tracker, await tracker.reserve(35));
    ctx.budget.chargeTokens(35);
    mocks.streamObject.mockReset();
    await expect(runAgentLoop({ skill: writerSkill(), ctx, input: {} })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(mocks.streamObject).not.toHaveBeenCalled();
  });
  // token 防线在 run 开始时由 ctx.budget.assertWithin() 执行；
  // 该异常必须原样冒泡给 orchestrator，不能在 agent-loop 内被吞掉。
  it('propagates BudgetExceededError thrown by assertWithin', async () => {
    const ctx = ctxStub();
    (ctx.budget.assertWithin as ReturnType<typeof vi.fn>).mockImplementation(() => {
      throw new BudgetExceededError('maxTokensPerJob', 600000, 500000);
    });

    await expect(runAgentLoop({
      skill: writerSkill(),
      ctx,
      input: { slug: 'any', subjectSlug: 'general' },
    })).rejects.toMatchObject({ name: 'BudgetExceededError' });
  });
});

describe('runAgentLoop 组合路径（tools + outputSchema）', () => {
  it('规划时只带回同主题实际读到的页面标识，检索命中、正文和其他轮次不透传', async () => {
    mocks.streamText.mockReset();
    const ctx = ctxStub();
    ctx.job.type = 'ingest';
    const read = toolDefStub('wiki.read');
    read.handler = async (_, toolCtx) => {
      toolCtx.onAccess?.({ slug: 'search-only', title: '搜索命中' });
      toolCtx.onAccess?.({ subjectSlug: 'other', slug: 'elsewhere', title: '外部', body: '别的主题' });
      for (let i = 0; i < 2; i++) toolCtx.onAccess?.({ slug: 'training', title: '训练', body: '正文不复制' });
      return {};
    };
    vi.mocked(ctx.toolRegistry.resolve).mockReturnValue([read]);
    const skill = { ...reviewerSkill(), id: 'ingest-planner', outputSchema: z.object({ ok: z.boolean() }) };
    for (const call of [true, false]) {
      mocks.streamText.mockImplementationOnce((opts: Record<string, unknown>) => {
        const tools = opts.tools as Record<string, { execute: (args: unknown) => Promise<unknown> }>;
        return streamTextResultStub({
          drive: async () => {
            if (call) await tools.wiki_read.execute({ slug: 'training' });
            await tools.finish.execute({ ok: true });
          },
          text: '', usage: { inputTokens: 1, outputTokens: 1 }, providerMetadata: {},
        });
      });
      const result = await runAgentLoop({ skill, ctx, input: {} });
      expect(result.output).toEqual({ ok: true });
      if (call) expect(result).toMatchObject({ plannerReadSlugs: ['training'] });
      else expect(result).not.toHaveProperty('plannerReadSlugs');
      expect(JSON.stringify(result)).not.toContain('正文不复制');
    }
  });

  it.each(['ingest', 're-enrich'] as const)('%s API 返回 finish 入参，只有采集在捕获结果后立即停步', async (type) => {
    mocks.streamText.mockReset();
    mocks.streamObject.mockReset();
    const ctx = ctxStub();
    ctx.job.type = type;
    const stops: boolean[] = [];
    // 模拟 AI SDK：流被消费时驱动注入的 finish.execute，随后正常收尾
    mocks.streamText.mockImplementationOnce((opts: Record<string, unknown>) => {
      const tools = opts.tools as Record<string, { execute: (args: unknown) => Promise<unknown> }>;
      const rules = Array.isArray(opts.stopWhen) ? opts.stopWhen : [opts.stopWhen];
      expect(rules).toContainEqual({ stepCount: ctx.budgetSnapshot.maxSteps });
      const shouldStop = () => rules.some((rule) => typeof rule === 'function' && rule());
      return streamTextResultStub({
        drive: async () => {
          stops.push(shouldStop());
          await tools.finish.execute({ title: 'Page', body: 'B' });
          stops.push(shouldStop());
        },
        text: '',
        usage: { inputTokens: 5, outputTokens: 7 },
        providerMetadata: {},
      });
    });
    const skill: SkillTemplate = {
      id: 'writer', name: 'Writer', description: '', version: 1,
      tools: ['wiki.read'], canDispatch: [], systemPrompt: 'sys',
      outputSchema: z.object({ title: z.string(), body: z.string() }),
    };
    (ctx.toolRegistry.resolve as ReturnType<typeof vi.fn>).mockReturnValue([toolDefStub('wiki.read')]);
    const res = await runAgentLoop({ skill, ctx, input: { slug: 'page' } });
    expect(res.output).toEqual({ title: 'Page', body: 'B' });
    expect(stops).toEqual([false, type === 'ingest']);
    expect(mocks.streamObject).not.toHaveBeenCalled();
  });
});

describe('runAgentLoop 组合路径 finish 入参校验失败重试', () => {
  // 真实复现：claude-opus 经 packyapi 偶发把 finish 工具调用的入参串吐成空，
  // AI SDK 以 {} 校验 writer schema 失败抛 InvalidToolInputError(toolName:'finish')。
  // 该抖动是间歇性的（同 job 多数页正常产出），不应让整个 ingest job 硬失败。
  const combinedWriter = (): SkillTemplate => ({
    id: 'writer', name: 'Writer', description: '', version: 1,
    tools: ['wiki.read'], canDispatch: [], systemPrompt: 'sys',
    outputSchema: z.object({ title: z.string(), body: z.string() }),
  });

  it.each(['missing', 'invalid'])('组合 API 自身失败用尽预算（%s）时先结算再拦截重试', async mode => {
    const ctx = ctxStub();
    ctx.budget = createBudgetTracker({ ...ctx.budgetSnapshot, maxTokensPerJob: 35 });
    (ctx.toolRegistry.resolve as ReturnType<typeof vi.fn>).mockReturnValue([toolDefStub('wiki.read')]);
    const usage = { inputTokens: 30, outputTokens: 5 };
    const error = Object.assign(new mocks.InvalidToolInputError({ toolName: 'finish', toolArgs: '' }), { usage });
    mocks.recordUsage.mockClear();
    mocks.streamText.mockReset().mockImplementation(() => streamTextResultStub(mode === 'invalid'
      ? { error } : { text: 'not JSON', usage: { inputTokens: 7, outputTokens: 2 }, totalUsage: usage }));
    await expect(runAgentLoop({ skill: combinedWriter(), ctx, input: {} })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(mocks.streamText).toHaveBeenCalledOnce();
    expect(ctx.budget.tokensUsed).toBe(35);
    expect(mocks.recordUsage).toHaveBeenCalledOnce();
    expect(mocks.recordUsage).toHaveBeenCalledWith(expect.objectContaining(usage));
  });

  it('组合生成失败后若并发任务已用尽额度，不启动重试', async () => {
    const ctx = ctxStub();
    ctx.budget = createBudgetTracker({ ...ctx.budgetSnapshot, maxTokensPerJob: 35 });
    (ctx.toolRegistry.resolve as ReturnType<typeof vi.fn>).mockReturnValue([toolDefStub('wiki.read')]);
    mocks.streamText.mockReset().mockImplementationOnce(() => {
      ctx.budget.chargeTokens(35);
      return streamTextResultStub({ error: new mocks.InvalidToolInputError({ toolName: 'finish', toolArgs: '' }) });
    });
    await expect(runAgentLoop({ skill: combinedWriter(), ctx, input: {} })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(mocks.streamText).toHaveBeenCalledOnce();
  });

  it('finish 入参校验失败时有界重试，下一次成功产出结构化结果', async () => {
    mocks.streamText.mockReset();
    mocks.streamObject.mockReset();
    mocks.streamText
      // 流式下工具入参校验失败以 error part 形式出现在 fullStream（SDK 语义）
      .mockImplementationOnce(() => streamTextResultStub({
        error: new mocks.InvalidToolInputError({ toolName: 'finish', toolArgs: '' }),
      }))
      .mockImplementationOnce((opts: Record<string, unknown>) => {
        const tools = opts.tools as Record<string, { execute: (a: unknown) => Promise<unknown> }>;
        return streamTextResultStub({
          drive: async () => { await tools.finish.execute({ title: 'Page', body: 'B' }); },
          text: '',
          usage: { inputTokens: 5, outputTokens: 7 },
          providerMetadata: {},
        });
      });

    const ctx = ctxStub();
    (ctx.toolRegistry.resolve as ReturnType<typeof vi.fn>).mockReturnValue([toolDefStub('wiki.read')]);

    const res = await runAgentLoop({ skill: combinedWriter(), ctx, input: { slug: 'page' } });
    expect(res.output).toEqual({ title: 'Page', body: 'B' });
    expect(mocks.streamText).toHaveBeenCalledTimes(2);
    expect(ctx.emit).toHaveBeenCalledWith(
      'agent:step',
      expect.stringContaining('retrying'),
      expect.objectContaining({ kind: 'finish-retry', attempt: 1 }),
    );
  });

  it('finish 入参持续校验失败时，重试耗尽（3 次）后上抛', async () => {
    mocks.streamText.mockReset();
    mocks.streamObject.mockReset();
    mocks.streamText.mockImplementation(() => streamTextResultStub({
      error: new mocks.InvalidToolInputError({ toolName: 'finish', toolArgs: '' }),
    }));

    const ctx = ctxStub();
    (ctx.toolRegistry.resolve as ReturnType<typeof vi.fn>).mockReturnValue([toolDefStub('wiki.read')]);

    await expect(runAgentLoop({ skill: combinedWriter(), ctx, input: { slug: 'page' } })).rejects.toThrow();
    expect(mocks.streamText).toHaveBeenCalledTimes(3);
  });
});

describe('runAgentLoop structured output schema retry', () => {
  // 复现 job ca2ccc92：模型返回围栏 + 裸引号，SDK 解析失败且 recover 救不回。
  // 原生 Anthropic 下同类缝：zod 比 JSON Schema 严（min(3) / refine）也走这里。
  const unrecoverable = (over: Record<string, unknown> = {}) => new mocks.NoObjectGeneratedError({
    text: '```json\n{"entry":{"action":"create","path":"p","content":"把空间"拉伸"或"压缩""}}\n```',
    usage: { inputTokens: 100, outputTokens: 50 },
    finishReason: 'stop',
    cause: new Error('JSON parsing failed'),
    ...over,
  });
  const good = { entry: { action: 'create', path: 'wiki/general/x.md', content: 'ok' } };

  it('另一页冲突后，已返回的错误响应仍记账，结构校验不再重试', async () => {
    const ctx = ctxStub();
    const conflict = new Error('page changed');
    ctx.assertCanDispatch = () => { if (mocks.streamObject.mock.calls.length) throw conflict; };
    mocks.streamObject.mockReset().mockReturnValueOnce(streamObjectResultStub({ rejectWith: unrecoverable() }));
    await expect(runAgentLoop({ skill: writerSkill(), ctx, input: {} })).rejects.toBe(conflict);
    expect(mocks.streamObject).toHaveBeenCalledOnce();
    expect(ctx.budget.chargeTokens).toHaveBeenCalledWith(150);
  });

  it('结构校验失败耗尽本页与任务预算后不再重试 API', async () => {
    mocks.recordUsage.mockClear();
    const ctx = ctxStub();
    const tracker = createBudgetTracker({ ...ctx.budgetSnapshot, maxTokensPerJob: 150 });
    ctx.budget = withReservation(tracker, await tracker.reserve(150));
    mocks.streamObject.mockReset().mockReturnValueOnce(streamObjectResultStub({ rejectWith: unrecoverable() }));
    await expect(runAgentLoop({ skill: writerSkill(), ctx, input: {} })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(mocks.streamObject).toHaveBeenCalledOnce();
    expect(tracker.tokensUsed).toBe(150);
    expect(mocks.recordUsage).toHaveBeenCalledWith(expect.objectContaining({ inputTokens: 100, outputTokens: 50 }));
  });

  it('不可恢复的 NoObjectGeneratedError → 带错误反馈重试 1 次并返回第二次结果', async () => {
    mocks.streamObject.mockReset();
    mocks.streamObject
      .mockReturnValueOnce(streamObjectResultStub({ rejectWith: unrecoverable() }))
      .mockReturnValueOnce(streamObjectResultStub({ object: good, usage: { inputTokens: 10, outputTokens: 20 } }));

    const ctx = ctxStub();
    const result = await runAgentLoop({ skill: writerSkill(), ctx, input: { slug: 'x' } });

    expect(result.output).toEqual(good);
    expect(mocks.streamObject).toHaveBeenCalledTimes(2);
    const secondCall = mocks.streamObject.mock.calls[1][0] as { messages: Array<{ role: string; content: string }> };
    expect(secondCall.messages[0].role).toBe('system');
    expect(secondCall.messages[0].content).toContain('STRUCTURED OUTPUT RETRY');
    expect(secondCall.messages[0].content).toContain('JSON parsing failed');
    expect(secondCall.messages[0].content).toContain('Return the requested entry.');
    // 失败尝试的 token 当场计入预算（100+50），再是最终结果（10+20）；重试前的闸门排在失败记账之后
    expect((ctx.budget.chargeTokens as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0])).toEqual([150, 30]);
    expect(ctx.budget.assertWithin).toHaveBeenCalledTimes(2);
    const chargeOrder = (ctx.budget.chargeTokens as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    const gateOrder = (ctx.budget.assertWithin as ReturnType<typeof vi.fn>).mock.invocationCallOrder[1];
    expect(chargeOrder).toBeLessThan(gateOrder);
    expect(ctx.emit).toHaveBeenCalledWith(
      'agent:step',
      expect.stringContaining('retrying structured output'),
      expect.objectContaining({ kind: 'structured-output-retry', attempt: 1, detail: expect.stringContaining('JSON parsing failed') }),
    );
  });

  it('两次都失败 → 抛出第二次错误，streamObject 恰调用 2 次', async () => {
    mocks.streamObject.mockReset();
    const second = unrecoverable({ cause: new Error('second failure') });
    mocks.streamObject
      .mockReturnValueOnce(streamObjectResultStub({ rejectWith: unrecoverable() }))
      .mockReturnValueOnce(streamObjectResultStub({ rejectWith: second }));

    const ctx = ctxStub();
    await expect(runAgentLoop({ skill: writerSkill(), ctx, input: { slug: 'x' } })).rejects.toBe(second);
    expect(mocks.streamObject).toHaveBeenCalledTimes(2);
    // 最终失败也不丢首次尝试的花费（评审 I-1）
    expect(ctx.budget.chargeTokens).toHaveBeenCalledWith(150);
  });

  it('finishReason=length（截断）→ 不重试', async () => {
    mocks.streamObject.mockReset();
    const err = unrecoverable({ finishReason: 'length' });
    mocks.streamObject.mockReturnValueOnce(streamObjectResultStub({ rejectWith: err }));

    await expect(runAgentLoop({ skill: writerSkill(), ctx: ctxStub(), input: { slug: 'x' } })).rejects.toBe(err);
    expect(mocks.streamObject).toHaveBeenCalledTimes(1);
  });

  it('可恢复的失败 → 走恢复，不重试', async () => {
    mocks.streamObject.mockReset();
    mocks.streamObject.mockReturnValueOnce(streamObjectResultStub({
      rejectWith: unrecoverable({ text: '```json\n' + JSON.stringify(good) + '\n```' }),
    }));

    const result = await runAgentLoop({ skill: writerSkill(), ctx: ctxStub(), input: { slug: 'x' } });
    expect(result.output).toEqual(good);
    expect(mocks.streamObject).toHaveBeenCalledTimes(1);
  });

  it('非 NoObjectGeneratedError 的普通错误 → 不重试', async () => {
    mocks.streamObject.mockReset();
    const err = Object.assign(new Error('boom'), { text: 'not json at all' });
    mocks.streamObject.mockReturnValueOnce(streamObjectResultStub({ rejectWith: err }));

    await expect(runAgentLoop({ skill: writerSkill(), ctx: ctxStub(), input: { slug: 'x' } })).rejects.toBe(err);
    expect(mocks.streamObject).toHaveBeenCalledTimes(1);
  });

  it('重试前发现已取消 → 抛 AgentCancelled，不发第二次请求', async () => {
    mocks.streamObject.mockReset();
    mocks.streamObject.mockReturnValueOnce(streamObjectResultStub({ rejectWith: unrecoverable() }));
    const ctx = ctxStub();
    let calls = 0;
    ctx.cancelled = () => ++calls > 1; // 首次闸门放行，重试前的闸门命中

    await expect(runAgentLoop({ skill: writerSkill(), ctx, input: { slug: 'x' } })).rejects.toBeInstanceOf(AgentCancelled);
    expect(mocks.streamObject).toHaveBeenCalledTimes(1);
  });
});

describe('runAgentLoop 工具循环路径注入 providerOptions', () => {
  // 本次故障的落点：两条 streamText 路径此前**完全没传** providerOptions，
  // 导致 provider 级默认（openai 的 store:false）无处注入，第二轮回填工具结果时
  // SDK 发出 item_reference，被不落库的 Responses 代理整单 400。
  // 见 docs/specs/2026-09-11-provider-defaults-openai-stateless-tools.md
  const SENTINEL = { openai: { store: false } };

  it('文本路径（无 outputSchema + tools）把 withProviderDefaults 结果传给 streamText', async () => {
    mocks.streamText.mockReset();
    mocks.withProviderDefaults.mockReset();
    mocks.withProviderDefaults.mockReturnValue(SENTINEL);
    mocks.streamText.mockReturnValueOnce(streamTextResultStub({
      text: 'done',
      usage: { inputTokens: 1, outputTokens: 2 },
    }));

    const ctx = ctxStub();
    (ctx.toolRegistry.resolve as ReturnType<typeof vi.fn>).mockReturnValue([toolDefStub('wiki.read')]);
    await runAgentLoop({ skill: reviewerSkill(), ctx, input: {} });

    const arg = mocks.streamText.mock.calls[0][0] as { providerOptions?: unknown };
    expect(arg.providerOptions).toBe(SENTINEL);
    // structured 必须为 false：SDK 层是纯文本调用，判成 true 会把 anthropic 的
    // structured-outputs beta header 漏到这条路径上。
    expect(mocks.withProviderDefaults).toHaveBeenCalledWith(
      expect.anything(),
      { structured: false },
    );
  });

  it('组合路径（outputSchema + tools）同样注入，且 structured 仍为 false', async () => {
    mocks.streamText.mockReset();
    mocks.streamObject.mockReset();
    mocks.withProviderDefaults.mockReset();
    mocks.withProviderDefaults.mockReturnValue(SENTINEL);
    mocks.streamText.mockImplementationOnce((opts: Record<string, unknown>) => {
      const tools = opts.tools as Record<string, { execute: (args: unknown) => Promise<unknown> }>;
      return streamTextResultStub({
        drive: async () => { await tools.finish.execute({ title: 'Page', body: 'B' }); },
        text: '',
        usage: { inputTokens: 5, outputTokens: 7 },
        providerMetadata: {},
      });
    });

    const skill: SkillTemplate = {
      id: 'writer', name: 'Writer', description: '', version: 1,
      tools: ['wiki.read'], canDispatch: [], systemPrompt: 'sys',
      outputSchema: z.object({ title: z.string(), body: z.string() }),
    };
    const ctx = ctxStub();
    (ctx.toolRegistry.resolve as ReturnType<typeof vi.fn>).mockReturnValue([toolDefStub('wiki.read')]);
    await runAgentLoop({ skill, ctx, input: { slug: 'page' } });

    const arg = mocks.streamText.mock.calls[0][0] as { providerOptions?: unknown };
    expect(arg.providerOptions).toBe(SENTINEL);
    // runCombinedAttempt 业务上产出结构化结果，但对 SDK 是纯文本 streamText 调用。
    expect(mocks.withProviderDefaults).toHaveBeenCalledWith(
      expect.anything(),
      { structured: false },
    );
  });
});
