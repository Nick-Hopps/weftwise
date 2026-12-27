import { APICallError, InvalidToolInputError } from 'ai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { runConcurrent } from '@/lib/concurrency';
import { runAgentLoop } from '../../agents/runtime/agent-loop';
import { runPipeline } from '../../agents/runtime/orchestrator';
import { createIngestSummaries, refreshPendingPathSummaries } from '../../services/reading-path-pending';
import { AgentCancelled } from '../../agents/runtime/errors';
import { BudgetExceededError, createBudgetTracker, withReservation } from '../../agents/runtime/budget';
import type { AgentContext, SkillTemplate } from '../../agents/types';
import { createCheckedFigureDeps } from '../../agents/tools/builtin/checked-figure';
import { generateStructuredOutput } from '../provider-registry';
import { hybridRankSlugs } from '../../search/hybrid-retrieval';

// 用真实 SDK 的 503 退避，替身放到供应商模型处，计数每次实际请求。
const transport = vi.hoisted(() => ({ request: vi.fn(), provider: 'openai', usage: vi.fn() }));
vi.mock('../provider-factory', () => {
  const model = {
    provider: 'test', specificationVersion: 'v2', modelId: 'test', supportedUrls: {},
    doStream: transport.request, doGenerate: transport.request,
  };
  return {
    getLanguageModel: () => model, getImageModel: () => model, IMAGE_MODEL_PROVIDERS: ['openai'],
    getEmbeddingModel: () => ({
      ...model, doEmbed: transport.request, supportsParallelCalls: true, maxEmbeddingsPerCall: 32,
    }),
  };
});
vi.mock('../config-loader', () => ({ getLLMConfig: () => ({ tasks: { embedding: { model: 'test' } } }) }));
vi.mock('../../db/repos/pages-repo', () => ({ searchPages: () => [{ page: { slug: 'text' } }] }));
vi.mock('../../search/web-search', () => ({ isWebSearchConfigured: () => false }));
vi.mock('../../search/semantic-search', () => ({ semanticSearch: () => [{ slug: 'vector' }] }));
vi.mock('../task-router', () => ({
  resolveTask: (task: string) => ({
    task, provider: { provider: transport.provider }, model: 'test', profileName: 'test',
    logLabel: 'test', timeoutMs: 5000, maxTokens: 1000, maxRetries: 2,
  }),
}));
vi.mock('../../db/repos/settings-repo', () => ({ getAgentTaskRouterMode: () => 'frontmatter-override' }));
vi.mock('../../db/repos/usage-repo', () => ({ recordUsage: transport.usage }));

const conflict = new Error('page changed');
let stopped = false;
const assertCanDispatch = () => { if (stopped) throw conflict; };

beforeEach(() => {
  stopped = false;
  transport.provider = 'openai';
  transport.usage.mockClear();
  transport.request.mockReset().mockImplementation(async () => {
    stopped = true;
    throw new APICallError({
      message: 'busy', url: 'https://test.invalid', requestBodyValues: {}, statusCode: 503,
      isRetryable: true, responseHeaders: { 'retry-after-ms': '1' },
    });
  });
});

const schema = z.object({ summary: z.string() });
function runSkill(kind: string) {
  const ctx = {
    job: { type: 'ingest' }, subject: { slug: 'general', id: 's' }, emit: vi.fn(),
    toolRegistry: { resolve: () => [] }, budgetSnapshot: { maxSteps: 6 },
    budget: { assertWithin: vi.fn() }, cancelled: () => false, assertCanDispatch,
  } as unknown as AgentContext;
  const skill: SkillTemplate = {
    id: 'ingest-writer', name: 'writer', version: 1, description: 'test',
    tools: kind === '工具' ? ['wiki.read'] : [], canDispatch: [], systemPrompt: 'test',
    outputSchema: kind === '正文' ? undefined : schema,
  };
  return runAgentLoop({ skill, ctx, input: { slug: 'one' } });
}

const summary = (guard: () => void) =>
  generateStructuredOutput('reading-path:summary', schema, 'summary', 'test', {}, { assertCanDispatch: guard });

it.each(['正文', '结构化', '工具', '路线摘要', '生图', 'Gemini 生图', '图片核查'])(
  '%s 遇到 503 后同批任务停止，SDK 内部重试不再次访问服务',
  async kind => {
    const call = () => {
      if (kind === '路线摘要') return summary(assertCanDispatch);
      const deps = createCheckedFigureDeps();
      if (kind === '图片核查') return deps.check({
        items: ['a'], image: { data: new Uint8Array([1]), mediaType: 'image/png' }, assertCanDispatch,
      });
      if (kind.endsWith('生图')) {
        if (kind.startsWith('Gemini')) transport.provider = 'google';
        return deps.generate({ buildPrompt: () => 'test', aspectRatio: '1:1', assertCanDispatch });
      }
      return runSkill(kind);
    };
    const error = await call().catch(err => err);
    expect(transport.request).toHaveBeenCalledOnce();
    expect(error).toBe(conflict);
    expect(conflict.message).toBe('page changed');
  },
);

it('向量请求首次 503 后同批冲突，禁止后续 SDK 请求，保留冲突原因', async () => {
  const error = await hybridRankSlugs('s', 'query', 5, assertCanDispatch).catch(err => err);
  expect(transport.request).toHaveBeenCalledOnce();
  expect(error).toBe(conflict);
});

it('未停止时向量请求仍能重试和回退，成功时混合检索并记录用量', async () => {
  expect(await hybridRankSlugs('s', 'query', 5, () => {})).toEqual(['text']);
  expect(transport.request).toHaveBeenCalledTimes(3);
  transport.request.mockResolvedValueOnce({ embeddings: [[1, 0]], usage: { tokens: 7 } });
  expect(await hybridRankSlugs('s', 'query', 5, () => {})).toEqual(['text', 'vector']);
  expect(transport.usage).toHaveBeenCalledOnce();
  expect(transport.usage).toHaveBeenCalledWith(expect.objectContaining({ inputTokens: 7, subjectId: 's' }));
});

it('未停止的任务保留模型原有的 SDK 重试次数', async () => {
  await expect(summary(() => {})).rejects.toThrow();
  expect(transport.request).toHaveBeenCalledTimes(3);
});

function step(tool: boolean, inputTokens = 11, text = '{"summary":"完成"}') {
  return { stream: new ReadableStream({
    start(controller) {
      controller.enqueue({ type: 'stream-start', warnings: [] });
      if (tool) {
        controller.enqueue({ type: 'tool-call', toolCallId: 't', toolName: 'wiki_read', input: '{}' });
      } else {
        controller.enqueue({ type: 'text-start', id: 'a' });
        controller.enqueue({ type: 'text-delta', id: 'a', delta: text });
        controller.enqueue({ type: 'text-end', id: 'a' });
      }
      controller.enqueue({
        type: 'finish', finishReason: tool ? 'tool-calls' : 'stop',
        usage: { inputTokens, outputTokens: 2, totalTokens: inputTokens + 2 },
      });
      controller.close();
    },
  }) };
}

it.each(['原文分块', '常规路线', '提前路线'].flatMap(phase => ['503', '格式'].map(failure => [phase, failure])))(
  '%s 首个摘要保存断点失败时，在途摘要的%s错误不得触发新请求',
  async (phase, failure) => {
    const busy = new Error('SQLITE_BUSY');
    const save = vi.fn(() => { throw busy; });
    const ids = ['a', 'b'];
    const budgetSnapshot = { maxSteps: 6, maxTokensPerJob: 10000, maxParallelSubAgents: 2 };
    const entries = ids.map(slug => ({
      action: 'create' as const, path: 'wiki/general/' + slug + '.md', content: '---\ntitle: ' + slug + '\n---\n\n定稿',
    }));
    const ctx = {
      job: { type: 'ingest' }, subject: { id: 's', slug: 'general', name: 'General', description: '' },
      toolRegistry: { resolve: () => [] }, budgetSnapshot, budget: createBudgetTracker(budgetSnapshot),
      cancelled: () => false, emit: vi.fn(), pending: { entries },
      chunkStore: new Map(ids.map(id => [id, { sourceId: 's', id, text: id }])),
      checkpoint: {
        getChunkSummary: () => undefined, putChunkSummary: save,
        pathSummaries: { get: () => undefined, put: save },
      },
    } as unknown as AgentContext;
    const content = phase === '原文分块' ? '{"summary":"完成"}' : '{"pathSummary":"完成"}';
    transport.request.mockReset().mockImplementationOnce(async () => step(false, 11, content))
      .mockImplementationOnce(async () => {
        await new Promise(resolve => setImmediate(resolve));
        if (failure === '格式') return step(false, 11, '{}');
        throw new APICallError({
          message: 'busy', statusCode: 503, url: 'https://test.invalid', requestBodyValues: {},
          isRetryable: true, responseHeaders: { 'retry-after-ms': '1' },
        });
      }).mockImplementation(async () => step(false, 11, content));
    const early = createIngestSummaries(ctx, () => 'zh');
    if (phase === '提前路线') entries.forEach(entry => early.onFinalPage(entry, 2, vi.fn()));
    const result = phase === '原文分块'
      ? runPipeline({
          ctx, initialInput: { chunks: ids.map(key => ({ key })) },
          steps: [{ kind: 'map', skillId: 'ingest-chunk-summarizer', fromOutput: 'chunks', intoOutput: 'chunks', checkpointAs: 'chunk-summary' }],
          resolveSkill: id => ({ id, name: id, description: 'test', version: 1, tools: [], canDispatch: [], systemPrompt: 'test', outputSchema: schema }),
        })
      : refreshPendingPathSummaries(ctx, 'zh', 'ingest:warn', early);
    await expect(result).rejects.toBe(busy);
    await early.drain();
    expect(transport.request).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledOnce();
  },
);

it.each(['无有效输出', 'finish 参数错误'])('组合工具首次%s后重试，已抵扣的步骤用量不重复入账', async mode => {
  const budgetSnapshot = { maxSteps: 5, maxTokensPerJob: 10000, maxParallelSubAgents: 1 };
  const budget = createBudgetTracker(budgetSnapshot);
  const stopDispatch = vi.fn();
  transport.request.mockReset().mockImplementationOnce(async () => mode === '无有效输出' ? step(false, 11, 'invalid') : {
    stream: new ReadableStream({ start(c) {
      c.enqueue({ type: 'stream-start', warnings: [] });
      c.enqueue({ type: 'error', error: new InvalidToolInputError({ toolName: 'finish', toolInput: '{}', cause: 'missing' }) });
      c.enqueue({ type: 'finish', finishReason: 'error', usage: { inputTokens: 11, outputTokens: 2, totalTokens: 13 } });
      c.close();
    } }),
  })
    .mockImplementationOnce(async () => step(false));
  const ctx = {
    job: { type: 'ingest' }, subject: { id: 's', slug: 'general' }, emit: vi.fn(),
    toolRegistry: { resolve: () => [] }, budgetSnapshot, budget, cancelled: () => false, stopDispatch,
  } as unknown as AgentContext;
  const skill: SkillTemplate = {
    id: 'ingest-writer', name: 'writer', version: 1, description: 'test',
    tools: ['wiki.read'], canDispatch: [], systemPrompt: 'test', outputSchema: schema,
  };
  await expect(runAgentLoop({ skill, ctx, input: {} })).resolves.toMatchObject({ output: { summary: '完成' } });
  expect(stopDispatch).not.toHaveBeenCalled();
  expect(transport.request).toHaveBeenCalledTimes(2);
  expect(budget.tokensUsed).toBe(26);
  expect(transport.usage).toHaveBeenCalledTimes(2);
  for (const [usage] of transport.usage.mock.calls) {
    expect(usage).toEqual(expect.objectContaining({ inputTokens: 11, outputTokens: 2 }));
  }
});

function delayedAnthropic(hold: (finish: (error?: Error) => void) => void) {
  // 使用真实协议适配器，仅替换 HTTP 传输。message_stop 后保持连接打开。
  const events = [
    { type: 'message_start', message: { id: 'm', model: 'test', usage: { input_tokens: 4998 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't', name: 'json', input: {} } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"summary":"完成"}' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 2 } },
    { type: 'message_stop' },
  ];
  const model = createAnthropic({
    apiKey: 'test', baseURL: 'https://test.invalid',
    fetch: async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        for (const event of events) {
          controller.enqueue(encoder.encode('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n'));
        }
        hold(error => error ? controller.error(error) : controller.close());
      },
    }), { headers: { 'Content-Type': 'text/event-stream' } }),
  })('claude-3-5-sonnet-latest');
  return model.doStream.bind(model);
}

it.each(['结构化核查', '图片核查'].flatMap(stage => ['延迟关闭', '断连'].map(end => [stage, end])))(
  '%s 报告 finish 后%s，另一页不能超额发出工具后续请求，两笔用量各结算一次',
  async (stage, end) => {
    const budgetSnapshot = { maxSteps: 5, maxTokensPerJob: 10000, maxParallelSubAgents: 2 };
    const budget = createBudgetTracker(budgetSnapshot);
    const [verification, writing] = await Promise.all([budget.reserve(3000), budget.reserve(3000)]);
    const tool = {
      name: 'wiki.read', description: 'read', source: 'builtin', sideEffect: 'none', inputSchema: z.object({}),
      handler: vi.fn(async () => 'ok'),
    };
    const ctx = {
      job: { type: 'ingest' }, subject: { id: 's', slug: 'general' }, emit: vi.fn(),
      toolRegistry: { resolve: () => [tool] }, budgetSnapshot, budget: withReservation(budget, verification),
      cancelled: () => false, assertCanDispatch,
    } as unknown as AgentContext;
    let finish!: (error?: Error) => void;
    transport.request.mockReset().mockImplementationOnce(delayedAnthropic(close => { finish = close; }))
      .mockImplementationOnce(async () => step(true, 4998)).mockImplementation(async () => step(false));
    const skill: SkillTemplate = {
      id: 'ingest-verifier', name: 'verify', version: 1, description: 'test',
      tools: [], canDispatch: [], systemPrompt: 'test', outputSchema: schema,
    };
    const checking = stage === '结构化核查'
      ? runAgentLoop({ skill, ctx, input: { slug: 'verify' } }).then(result => result.output)
      : generateStructuredOutput('ingest:figure-check', schema, 'check', 'test', {}, {
          assertCanDispatch, usageSubjectId: 's',
          onUsage: usage => ctx.budget.chargeTokens((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)),
        });
    await new Promise(resolve => setImmediate(resolve));
    const beforeWriting = budget.tokensUsed;
    const written = await runAgentLoop({
      ctx: { ...ctx, budget: withReservation(budget, writing) },
      skill: { ...skill, id: 'ingest-writer', name: 'writer', tools: ['wiki.read'], outputSchema: undefined },
      input: { slug: 'write' },
    }).catch(error => error);
    finish(end === '断连' ? new Error('connection interrupted') : undefined);
    if (end === '断连') await expect(checking).rejects.toThrow();
    else await expect(checking).resolves.toEqual({ summary: '完成' });
    expect.soft(beforeWriting).toBe(5000);
    expect.soft(transport.request).toHaveBeenCalledTimes(2);
    expect.soft(budget.tokensUsed).toBe(10000);
    expect.soft(transport.usage.mock.calls.map(([entry]) => entry.inputTokens + entry.outputTokens)).toEqual([5000, 5000]);
    expect(written).toBeInstanceOf(BudgetExceededError);
  },
);

it.each(['修复', '重试', '重试耗尽'])('结构化回复格式错误后%s，每次响应只记一次用量', async mode => {
  const budgetSnapshot = { maxSteps: 5, maxTokensPerJob: 10000, maxParallelSubAgents: 2 };
  const budget = createBudgetTracker(budgetSnapshot);
  const ctx = {
    job: { type: 'ingest' }, subject: { id: 's', slug: 'general' }, emit: vi.fn(),
    toolRegistry: { resolve: () => [] }, budgetSnapshot, budget, cancelled: () => false, assertCanDispatch,
  } as unknown as AgentContext;
  const skill: SkillTemplate = {
    id: 'ingest-verifier', name: 'verify', version: 1, description: 'test',
    tools: [], canDispatch: [], systemPrompt: 'test', outputSchema: z.object({ result: schema }),
  };
  const result = { summary: '完成' };
  transport.request.mockReset().mockImplementationOnce(async () =>
    step(false, 11, mode === '修复' ? JSON.stringify({ result: JSON.stringify(result) }) : '{}'))
    .mockImplementation(async () => step(false, 16, mode === '重试耗尽' ? '{}' : JSON.stringify({ result })));
  const request = runAgentLoop({ skill, ctx, input: { slug: 'one' } });
  if (mode === '重试耗尽') await expect(request).rejects.toThrow();
  else await expect(request).resolves.toMatchObject({ output: { result }, tokensUsed: mode === '修复' ? 13 : 18 });
  expect(transport.request).toHaveBeenCalledTimes(mode === '修复' ? 1 : 2);
  expect(budget.tokensUsed).toBe(mode === '修复' ? 13 : 31);
  expect(transport.usage.mock.calls.map(([entry]) => entry.inputTokens + entry.outputTokens))
    .toEqual(mode === '修复' ? [13] : [13, 18]);
});

it('一页缺少 finish 导致同批停派时，另一页只结算自己已经返回的工具用量', async () => {
  const budgetSnapshot = { maxSteps: 5, maxTokensPerJob: 10000, maxParallelSubAgents: 2 };
  const budget = createBudgetTracker(budgetSnapshot);
  let release!: () => void;
  const untilFailure = new Promise<void>(resolve => { release = resolve; });
  const tool = {
    name: 'wiki.read', description: 'read', source: 'builtin', sideEffect: 'none', inputSchema: z.object({}),
    handler: vi.fn(async () => { await untilFailure; return 'ok'; }),
  };
  const skill: SkillTemplate = {
    id: 'ingest-enricher', name: 'enricher', version: 1, description: 'test',
    tools: ['wiki.read'], canDispatch: [], systemPrompt: 'test', outputSchema: schema,
  };
  transport.request.mockReset().mockImplementationOnce(async () => step(true))
    .mockImplementation(async () => step(false, 498, 'invalid'));
  let next = 0;
  let firstError: unknown;
  const result = await runConcurrent(2, () => next < 2 ? next++ : undefined, async (i, checkStopped, stop) => {
    const ctx = {
      job: { type: 'ingest' }, subject: { id: 's', slug: 'general' }, emit: vi.fn(),
      toolRegistry: { resolve: () => [tool] }, budgetSnapshot, budget, cancelled: () => false,
      assertCanDispatch: checkStopped, stopDispatch: stop,
    } as unknown as AgentContext;
    try {
      await runAgentLoop({
        skill: i === 0 ? { ...skill, id: 'ingest-writer', name: 'writer', outputSchema: undefined } : skill,
        ctx, input: { slug: 'p' + i },
      });
    } catch (error) {
      if (i === 1) {
        firstError = error;
        stop(error);
        release();
      }
      throw error;
    }
  }).catch(error => error);
  expect(result).toBe(firstError);
  expect(result).toMatchObject({ message: expect.stringContaining('did not call finish') });
  expect(tool.handler).toHaveBeenCalledOnce();
  expect(transport.request).toHaveBeenCalledTimes(4);
  expect(budget.tokensUsed).toBe(3 * 500 + 13);
  expect(transport.usage.mock.calls.map(([entry]) => entry.inputTokens + entry.outputTokens)).toEqual([500, 500, 500, 13]);
});

it.each(['排队', '在途格式错误', '在途无效修改', '在途无证据链接', '在途成功'])('核查断点保存失败先停派，续传只跳过已完成核查的页面（%s）', async mode => {
  const budgetSnapshot = { maxSteps: 5, maxTokensPerJob: 10000, maxParallelSubAgents: 2 };
  const entry = (slug: string) => ({ action: 'create', path: 'wiki/general/' + slug + '.md', content: '原稿 ' + slug });
  const verified = new Map<string, ReturnType<typeof entry>>();
  const busy = new Error('SQLITE_BUSY');
  let release!: () => void;
  const failed = new Promise<void>(resolve => { release = resolve; });
  let first = true;
  const emit = vi.fn();
  const overlay = { snapshot: () => overlay, putEntries: vi.fn() };
  const checkpoint = {
    getWriterPage: entry, getEnricherPage: entry, deleteWriterStage: vi.fn(),
    getVerifierPage: (slug: string) => verified.get(slug),
    putVerifierPage(slug: string, page: ReturnType<typeof entry>) {
      if (first && slug === 'a') {
        release();
        throw busy;
      }
      verified.set(slug, page);
    },
  };
  const run = () => {
    const budget = createBudgetTracker(budgetSnapshot);
    if (mode === '排队') budget.chargeTokens(5000);
    const ctx = {
      job: { type: 'ingest' }, subject: { id: 's', slug: 'general' }, emit, overlay, checkpoint,
      toolRegistry: { resolve: () => [] }, budgetSnapshot, budget, cancelled: () => false,
      estimateFanoutReserve: () => 3000, pending: { entries: [] }, chunkStore: new Map(),
    } as unknown as AgentContext;
    return runPipeline({
      ctx, initialInput: { subjectSlug: 'general', pages: [{ slug: 'a' }, { slug: 'b' }] },
      steps: [
        { kind: 'fanout', skillId: 'ingest-writer', fromOutput: 'pages', checkpointAs: 'writer-page' },
        { kind: 'fanout', afterEachPage: true, skillId: 'ingest-enricher', fromOutput: 'pages', injectPriorPageAs: 'draftContent', checkpointAs: 'enricher-page' },
        { kind: 'verify', afterEachPage: true, fromOutput: 'pages', injectPriorPageAs: 'content', checkpointAs: 'verifier-page' },
      ],
      resolveSkill: id => ({
        id, name: id, description: 'test', version: 1, tools: [], canDispatch: [], systemPrompt: 'test',
        outputSchema: z.object({ edits: z.array(z.object({ before: z.string(), after: z.string() })) }),
      }),
    });
  };
  const valid = () => step(false, 11, '{"edits":[]}');
  transport.request.mockReset().mockImplementationOnce(async () => valid()).mockImplementation(async () => {
    if (first) {
      await failed;
      if (mode === '在途格式错误') return step(false, 11, 'invalid');
      if (mode === '在途无效修改') return step(false, 11, '{"edits":[{"before":"不存在","after":"新稿"}]}');
      if (mode === '在途无证据链接') return step(false, 11, '{"edits":[{"before":"原稿","after":"[新稿](https://example.org/)"}]}');
    }
    return valid();
  });
  await expect(run()).rejects.toBe(busy);
  expect(transport.request).toHaveBeenCalledTimes(mode === '排队' ? 1 : 2);
  expect([...verified.keys()]).toEqual(mode === '在途成功' ? ['b'] : []);
  expect(emit.mock.calls.some(([event, , data]) => event === 'ingest:verify' && data.outcome === 'unverified')).toBe(false);
  first = false;
  transport.request.mockClear();
  await run();
  expect(transport.request).toHaveBeenCalledTimes(mode === '在途成功' ? 1 : 2);
  expect([...verified.keys()].sort()).toEqual(['a', 'b']);
});

it.each(['连接断开', '错误事件'])('工具流%s即停派，须等已启动图片工具结算后退出', async mode => {
  const budgetSnapshot = { maxSteps: 5, maxTokensPerJob: 10000, maxParallelSubAgents: 2 };
  const budget = createBudgetTracker(budgetSnapshot);
  const error = new Error('provider disconnected');
  const check = vi.fn();
  let failure: unknown;
  let controller!: ReadableStreamDefaultController;
  let release!: () => void;
  let started!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  const ctx = {
    job: { type: 'ingest' }, subject: { id: 's', slug: 'general' }, emit: vi.fn(),
    budgetSnapshot, budget, cancelled: () => false,
    assertCanDispatch: () => { if (failure) throw failure; },
    stopDispatch: (reason: unknown) => { failure ??= reason; },
    toolRegistry: { resolve: () => [{
      name: 'image.generate', description: 'image', source: 'builtin', sideEffect: 'none', inputSchema: z.object({}),
      handler: async () => {
        started();
        await wait;
        budget.chargeTokens(100);
        ctx.assertCanDispatch?.();
        check();
        return 'ok';
      },
    }] },
  } as unknown as AgentContext;
  transport.request.mockReset().mockImplementationOnce(async () => ({
    stream: new ReadableStream({ start(c) {
      controller = c;
      c.enqueue({ type: 'stream-start', warnings: [] });
      c.enqueue({ type: 'tool-call', toolCallId: 'i', toolName: 'image_generate', input: '{}' });
    } }),
  })).mockImplementation(async () => step(false));
  const skill: SkillTemplate = {
    id: 'ingest-enricher', name: 'enricher', version: 1, description: 'test',
    tools: ['image.generate'], canDispatch: [], systemPrompt: 'test', outputSchema: schema,
  };
  let settledAt: number | undefined;
  const result = runAgentLoop({ skill, ctx, input: { slug: 'p' } })
    .catch(err => err).finally(() => { settledAt = budget.tokensUsed; });
  await running;
  if (mode === '连接断开') {
    controller.error(error);
  } else {
    controller.enqueue({ type: 'error', error });
    controller.enqueue({ type: 'finish', finishReason: 'error', usage: { inputTokens: 11, outputTokens: 2, totalTokens: 13 } });
    controller.close();
  }
  await new Promise(resolve => setImmediate(resolve));
  const beforeRelease = { failure, settledAt };
  release();
  expect(await result).toBe(error);
  expect(beforeRelease).toEqual({ failure: error, settledAt: undefined });
  expect(check).not.toHaveBeenCalled();
  expect(transport.request).toHaveBeenCalledOnce();
  expect(settledAt).toBe(mode === '连接断开' ? 100 : 113);
});

it.each(['同步', '首个工具较慢'])('两个并行工具循环同时用完共享额度，均不得再发请求，按各自已完成的步骤结算一次（%s）', async mode => {
  const budgetSnapshot = { maxSteps: 5, maxTokensPerJob: 10000, maxParallelSubAgents: 2 };
  const tracker = createBudgetTracker(budgetSnapshot);
  const reservations = await Promise.all([tracker.reserve(3000), tracker.reserve(3000)]);
  let calls = 0;
  transport.request.mockReset().mockImplementation(async () => ++calls <= 2 ? step(true, 4998) : step(false));
  let first = true;
  const tool = {
    name: 'wiki.read', description: 'read', source: 'builtin', sideEffect: 'none', inputSchema: z.object({}),
    handler: vi.fn(async () => {
      if (mode === '首个工具较慢' && first) {
        first = false;
        await new Promise(resolve => setImmediate(resolve));
      }
      return 'ok';
    }),
  };
  const skill: SkillTemplate = {
    id: 'ingest-writer', name: 'writer', version: 1, description: 'test',
    tools: ['wiki.read'], canDispatch: [], systemPrompt: 'test',
  };
  const results = await Promise.all(reservations.map(async (reservation, i) => {
    const ctx = {
      job: { type: 'ingest' }, subject: { id: 's', slug: 'general' }, emit: vi.fn(),
      toolRegistry: { resolve: () => [tool] }, budgetSnapshot, budget: withReservation(tracker, reservation), cancelled: () => false,
    } as unknown as AgentContext;
    return runAgentLoop({ skill, ctx, input: { slug: 'p' + i } }).catch(err => err);
  }));
  expect(tool.handler).toHaveBeenCalledTimes(2);
  expect(transport.request).toHaveBeenCalledTimes(2);
  for (const result of results) expect(result).toBeInstanceOf(BudgetExceededError);
  expect(tracker.tokensUsed).toBe(10000);
  expect(transport.usage).toHaveBeenCalledTimes(2);
  for (const [usage] of transport.usage.mock.calls) {
    expect(usage).toEqual(expect.objectContaining({ inputTokens: 4998, outputTokens: 2 }));
  }
});

it.each(['步数', '步数且取消', '令牌', '预留', '后续还有额度'])(
  'API 工具步骤达到限制时先结算已用额度，下一步不得挤占其他页（%s）',
  async reason => {
    const limitSteps = reason.startsWith('步数');
    const budgetSnapshot = { maxSteps: limitSteps ? 1 : 3, maxTokensPerJob: 10000, maxParallelSubAgents: 2 };
    const tracker = createBudgetTracker(budgetSnapshot);
    const reserved = reason === '预留' || reason === '后续还有额度';
    const other = reserved ? await tracker.reserve(4000) : undefined;
    const own = reserved ? await tracker.reserve(6000) : undefined;
    const budget = own ? withReservation(tracker, own) : tracker;
    const second = reason === '后续还有额度';
    const spent = limitSteps ? 13 : reserved ? (second ? 5987 : 6000) : 10000;
    let cancelled = false;
    const tool = {
      name: 'wiki.read', description: 'read', source: 'builtin', sideEffect: 'none', inputSchema: z.object({}),
      handler: vi.fn(async () => { cancelled = reason === '步数且取消'; return 'ok'; }),
    };
    transport.request.mockReset().mockImplementationOnce(async () => step(true, spent - 2))
      .mockImplementation(async () => step(false));
    const ctx = {
      job: { type: 'ingest' }, subject: { id: 's', slug: 'general' }, emit: vi.fn(),
      toolRegistry: { resolve: () => [tool] }, budgetSnapshot, budget, cancelled: () => cancelled,
    } as unknown as AgentContext;
    const skill: SkillTemplate = {
      id: 'ingest-writer', name: 'writer', version: 1, description: 'test',
      tools: ['wiki.read'], canDispatch: [], systemPrompt: 'test',
    };
    const result = await runAgentLoop({ skill, ctx, input: {} }).catch(err => err);
    expect(tool.handler).toHaveBeenCalledOnce();
    expect(transport.request).toHaveBeenCalledTimes(second ? 2 : 1);
    expect(budget.tokensUsed).toBe(spent + (second ? 13 : 0));
    expect(transport.usage).toHaveBeenCalledOnce();
    expect(transport.usage).toHaveBeenCalledWith(expect.objectContaining({
      inputTokens: spent - 2 + (second ? 11 : 0), outputTokens: second ? 4 : 2,
    }));
    if (second) expect(result.tokensUsed).toBe(6000);
    else if (cancelled) expect(result).toBeInstanceOf(AgentCancelled);
    else expect(result).toBeInstanceOf(BudgetExceededError);
    if (other) expect(() => tracker.assertWithin(other)).not.toThrow();
  },
);

it.each(['正文', '组合'].flatMap(kind => ['冲突', '取消', '完成'].map(reason => [kind, reason])))(
  '%s 读工具后%s，仅结算已发请求并且只记一次总量',
  async (kind, reason) => {
    let cancelled = false;
    transport.request.mockReset().mockImplementationOnce(async () => step(true)).mockImplementation(async () => step(false));
    const chargeTokens = vi.fn();
    const tool = {
      name: 'wiki.read', description: 'read', source: 'builtin', sideEffect: 'none', inputSchema: z.object({}),
      handler: vi.fn(async () => {
        stopped = reason === '冲突';
        cancelled = reason === '取消';
        return 'ok';
      }),
    };
    const ctx = {
      job: { type: 'ingest' }, subject: { slug: 'general', id: 's' }, emit: vi.fn(),
      toolRegistry: { resolve: () => [tool] }, budgetSnapshot: { maxSteps: 6 },
      budget: { assertWithin: vi.fn(), chargeTokens }, cancelled: () => cancelled, assertCanDispatch,
    } as unknown as AgentContext;
    const skill: SkillTemplate = {
      id: 'ingest-writer', name: 'writer', version: 1, description: 'test',
      tools: ['wiki.read'], canDispatch: [], systemPrompt: 'test', outputSchema: kind === '正文' ? undefined : schema,
    };
    const result = await runAgentLoop({ skill, ctx, input: { slug: 'one' } }).catch(err => err);
    expect(tool.handler).toHaveBeenCalledOnce();
    if (reason === '冲突') expect(result).toBe(conflict);
    if (reason === '取消') expect(result).toBeInstanceOf(AgentCancelled);
    if (reason === '完成') expect(result.tokensUsed).toBe(26);
    const count = reason === '完成' ? 2 : 1;
    expect(transport.request).toHaveBeenCalledTimes(count);
    expect(chargeTokens.mock.calls).toEqual(count === 1 ? [[13]] : [[13], [13]]);
    expect(chargeTokens.mock.calls.flat().reduce((a, b) => a + b, 0)).toBe(13 * count);
    expect(transport.usage).toHaveBeenCalledOnce();
    expect(transport.usage).toHaveBeenCalledWith(expect.objectContaining({
      subjectId: 's', inputTokens: 11 * count, outputTokens: 2 * count,
    }));
  },
);
