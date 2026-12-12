import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateText, stepCountIs, streamObject, streamText, tool } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { LLMConfigFileSchema, LLMProviderProfileSchema, type ResolvedTaskRoute } from '../config-schema';
import { getLanguageModel, getEmbeddingModel, getImageModel, resetProviderFactoryCache } from '../provider-factory';
import { collectStreamObject, collectStreamText } from '../stream-aggregate';

const providers = ['codex-cli', 'claude-code'] as const;
let dir: string;
beforeEach(() => {
  resetProviderFactoryCache();
  dir = mkdtempSync(join(tmpdir(), 'weftwise-test-'));
  vi.stubEnv('PATH', dir);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetProviderFactoryCache();
  rmSync(dir, { recursive: true, force: true });
});

// 真实子进程和 SDK，绝不回退到本机已登录的 CLI。
function fake(command: string, script: string) {
  writeFileSync(join(dir, command), `#!${process.execPath}
const fs = require('node:fs');
const stdin = fs.readFileSync(0, 'utf8');
const args = process.argv.slice(2);
const emit = event => console.log(JSON.stringify(event));
const reply = text => {
  if (${command === 'codex'}) {
    emit({type:'item.completed', item:{type:'agent_message',text}});
    emit({type:'turn.completed',usage:{input_tokens:10,cached_input_tokens:3,output_tokens:4}});
  } else {
    emit({type:'result',subtype:'success',is_error:false,result:text,
      usage:{input_tokens:5,cache_creation_input_tokens:2,cache_read_input_tokens:3,output_tokens:4}});
  }
};
${script}`, { mode: 0o700 });
}

describe.each(providers)('%s', (provider) => {
  const command = provider === 'codex-cli' ? 'codex' : 'claude';
  const route = (model = 'default', timeoutMs = 5000): ResolvedTaskRoute => ({
    task: 'query', profileName: provider, provider: LLMProviderProfileSchema.parse({ provider }),
    model, timeoutMs, maxTokens: 1000, logLabel: provider + ':' + model,
  });
  const model = () => getLanguageModel(route());
  beforeEach(() => fake(command, 'process.exit(41)'));

  it('接受免钥 profile，拒绝额外命令、密钥和非文本路由', () => {
    expect(LLMConfigFileSchema.safeParse({
      version: 1, providers: { local: { provider } }, tasks: {}, defaults: { profile: 'local', model: 'default' },
    }).success).toBe(true);
    for (const extra of [{ command: 'sh' }, { apiKeyEnv: 'KEY' }, { baseURL: 'http://proxy.test' }]) {
      expect(LLMProviderProfileSchema.safeParse({ provider, ...extra }).success).toBe(false);
    }
    expect(() => getEmbeddingModel(route())).toThrow(/embedding/);
    expect(() => getImageModel(route())).toThrow(/image/);
    expect(model()).toMatchObject({ provider, specificationVersion: 'v2' });
  });

  it('流式回答按客户端终态只结算一次，带上模型和主题', async () => {
    const router = await import('../task-router');
    const usage = await import('../../db/repos/usage-repo');
    const { streamTextResponse } = await import('../provider-registry');
    vi.spyOn(router, 'resolveTask').mockReturnValue(route());
    const record = vi.spyOn(usage, 'recordUsage').mockReturnValue(true);
    fake(command, "reply('hello')");
    const stream = streamTextResponse('query', 'sys', 'q', undefined, {}, 'subject');
    expect(await stream.text).toBe('hello');
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({
      inputTokens: 10, outputTokens: 4, task: 'query', model: provider + ':default', subjectId: 'subject',
    }));
  });

  it('用 stdin 传正文，隔离应用密钥、工具与工作目录，默认模型不传参', async () => {
    for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'WIKI_API_KEY']) vi.stubEnv(key, 'app-secret');
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://gateway.test');
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'gateway-token');
    fake(command, `
      reply(JSON.stringify({args, cwd: process.cwd(), hasInput: stdin.includes('私有原文') && stdin.includes('系统词'),
        leaks: Object.values(process.env).includes('app-secret'), gateway:process.env.ANTHROPIC_BASE_URL,
        hasToken:process.env.ANTHROPIC_AUTH_TOKEN === 'gateway-token'}));
    `);
    const out = await collectStreamText(streamText({ model: model(), system: '系统词', prompt: '私有原文 $(exit 5)' }));
    const data = JSON.parse(out.text);
    expect(data.hasInput).toBe(true);
    expect(data.leaks).toBe(false);
    expect(data.args.join(' ')).not.toMatch(/私有原文|系统词|--model/);
    expect(data.cwd).not.toBe(process.cwd());
    expect(() => readFileSync(data.cwd)).toThrow(/ENOENT/);
    expect(data.args).toEqual(expect.arrayContaining(command === 'codex'
      ? ['exec', '--json', '--ephemeral', 'read-only', 'shell_tool']
      : ['-p', '--safe-mode', '--tools', '', '--strict-mcp-config', '--no-session-persistence']));
    expect(data.gateway).toBe(command === 'claude' ? 'https://gateway.test' : undefined);
    expect(data.hasToken).toBe(command === 'claude');
    const args: string[] = data.args;
    if (command === 'codex') {
      expect(args).toContain('--ignore-user-config');
      expect(args[args.indexOf('--sandbox') + 1]).toBe('read-only');
      expect(args.flatMap((arg, i) => arg === '--disable' ? [args[i + 1]] : [])).toEqual(
        expect.arrayContaining(['shell_tool', 'apps', 'plugins', 'hooks', 'image_generation', 'multi_agent']),
      );
    } else {
      expect(args[args.indexOf('--tools') + 1]).toBe('');
      expect(args[args.indexOf('--setting-sources') + 1]).toBe('user');
    }
    expect(out.usage).toMatchObject({inputTokens: 10, outputTokens: 4, cachedInputTokens: 3});
  });

  it('结构化任务传 schema 和模型名，仍由 SDK 校验结果', async () => {
    fake(command, `
      if (!args.includes('model-x') || !stdin.includes('"score"')) process.exit(2);
      reply('{"score":7}');
    `);
    const result = await collectStreamObject(streamObject({
      model: getLanguageModel(route('model-x')), prompt: '评估', schema: z.object({ score: z.number() }),
    }));
    expect(result.object).toEqual({ score: 7 });
    await expect(collectStreamObject(streamObject({
      model: getLanguageModel(route('model-x')), prompt: '评估', schema: z.object({ score: z.string() }),
    }))).rejects.toThrow();
  });

  it('SDK 执行授权工具并回填多轮历史，末步只允许 finish，累计用量', async () => {
    fake(command, `
      const { tools } = JSON.parse(stdin.split('\\n').find(line => line.startsWith('{')));
      const expected = stdin.includes('独有返回值') ? ['finish'] : ['wiki.read', 'finish'];
      if (JSON.stringify(tools.map(t => t.name)) !== JSON.stringify(expected)) process.exit(3);
      if (stdin.includes('独有返回值')) reply('WEFTWISE_CALL\\n{"name":"finish","input":{"answer":"完成"}}');
      else reply('WEFTWISE_CALL\\n{"name":"wiki.read","input":{"slug":"test"}}');
    `);
    const read = vi.fn(async () => '独有返回值');
    const finish = vi.fn(async (input: { answer: string }) => input.answer);
    const result = streamText({
      model: model(), prompt: '完成任务', tools: {
        'wiki.read': tool({ inputSchema: z.object({ slug: z.string() }), execute: read }),
        finish: tool({ inputSchema: z.object({ answer: z.string() }), execute: finish }),
      },
      stopWhen: stepCountIs(2),
      prepareStep: ({ stepNumber }) => stepNumber === 1 ? { activeTools: ['finish'] } : {},
    });
    await collectStreamText(result);
    expect(read).toHaveBeenCalledOnce();
    expect(finish.mock.calls[0]?.[0]).toEqual({ answer: '完成' });
    expect(await result.totalUsage).toMatchObject({inputTokens: 20, outputTokens: 8});
  });

  it('带工具的普通回答保留 Markdown，拒绝越过 activeTools 调用工具', async () => {
    const execute = vi.fn(async () => 'never');
    const t = tool({ inputSchema: z.object({}), execute });
    const opts = { model: model(), prompt: '问', tools: { read: t, write: t }, activeTools: ['read'] as 'read'[] };
    fake(command, `reply('WEFTWISE_TEXT\\n## 答案\\n[[页面]]')`);
    expect((await generateText(opts)).text).toBe('## 答案\n[[页面]]');
    fake(command, `reply('WEFTWISE_CALL\\n{"name":"write","input":{}}')`);
    await expect(collectStreamText(streamText(opts))).rejects.toThrow(/write|工具/);
    expect(execute).not.toHaveBeenCalled();
  });

  it('缺终态、非零退出、模型错误不能返回成功，也不回显敏感信息', async () => {
    for (const script of [
      "emit({type:'item.completed',item:{type:'agent_message',text:'private'}})",
      "reply('private'); console.error('private'); process.exitCode=3",
      command === 'codex' ? "emit({type:'turn.failed',error:{message:'private'}})" :
        "emit({type:'result',subtype:'success',is_error:true,result:'private'})",
      "console.log('private not json')",
    ]) {
      fake(command, script);
      const err = await generateText({ model: model(), prompt: 'x' }).catch(e => e);
      expect(err).toBeInstanceOf(Error);
      expect(err.message).not.toContain('private');
    }
  });

  it('不可执行时给出有用诊断，超大输出受限', async () => {
    rmSync(join(dir, command));
    await expect(generateText({model: model(), prompt: 'x'})).rejects.toThrow(/PATH/);
    fake(command, "reply('x'.repeat(17 * 1024 * 1024))");
    await expect(generateText({model: model(), prompt: 'x'})).rejects.toThrow(/大小限制/);
  });

  it('超时和上层取消会结束子进程', async () => {
    fake(command, 'setInterval(()=>{}, 1000)');
    await expect(generateText({ model: getLanguageModel(route('default', 90)), prompt: 'x' })).rejects.toThrow(/timeout|超时/i);
    await expect(generateText({ model: model(), prompt: 'x', abortSignal: AbortSignal.timeout(90) })).rejects.toThrow();
  });
});

it.each(['message', 'turn', 'duplicate'])('Codex 终态后收到 %s 时不执行工具', async mode => {
  const execute = vi.fn(async () => 'no');
  fake('codex', `
    reply('WEFTWISE_TEXT\\nfirst');
    if (${mode === 'turn'}) emit({type:'turn.started'});
    if (${mode === 'duplicate'}) emit({type:'turn.completed',usage:{}});
    else emit({type:'item.completed',item:{type:'agent_message',text:'WEFTWISE_CALL\\n{"name":"do","input":{}}'}});
  `);
  const { createCliModel } = await import('../cli-model');
  const result = streamText({
    model: createCliModel('codex-cli','default',5000), prompt:'问',
    tools:{do: tool({ inputSchema: z.object({}), execute })},
  });
  await expect(collectStreamText(result)).rejects.toThrow();
  expect(execute).not.toHaveBeenCalled();
});

it('Claude 分段发送正文，不重复 result，也不输出思考过程', async () => {
  fake('claude', `
    const delta = text => emit({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta', text}}});
    emit({type:'stream_event',event:{type:'content_block_delta',delta:{type:'thinking_delta',thinking:'private'}}});
    delta('第一'); delta('段');
    reply('第一段');
  `);
  const { createCliModel } = await import('../cli-model');
  const result = streamText({ model: createCliModel('claude-code','default',5000), prompt:'文本' });
  const chunks = [];
  for await (const chunk of result.textStream) chunks.push(chunk);
  expect(chunks).toEqual(['第一', '段']);
});

it('Codex 不转发分析消息，工具请求缺少终态不能执行', async () => {
  fake('codex', `
    emit({type:'item.completed',item:{type:'agent_message',text:'前言'}});
    reply('结果');
  `);
  const { createCliModel } = await import('../cli-model');
  const model = createCliModel('codex-cli','default',5000);
  expect((await generateText({model, prompt:'问'})).text).toBe('结果');
  const execute = vi.fn(async () => 'no');
  fake('codex', `emit({type:'item.completed',item:{type:'agent_message',text:'WEFTWISE_CALL\\n{"name":"do","input":{}}'}})`);
  await expect(generateText({model, prompt:'问', tools:{do: tool({ inputSchema: z.object({}), execute })}})).rejects.toThrow();
  expect(execute).not.toHaveBeenCalled();
});

it.each([false, true])('Ingest 的 finish 停止、累计用量与进程取消 (cancel=%s)', async cancel => {
  const { runAgentLoop } = await import('../../agents/runtime/agent-loop');
  const router = await import('../task-router');
  const settings = await import('../../db/repos/settings-repo');
  const usage = await import('../../db/repos/usage-repo');
  vi.spyOn(router, 'resolveTask').mockReturnValue({
    task: 'ingest:planner', profileName: 'local', provider: { provider: 'codex-cli' },
    model: 'default', timeoutMs: 5000, maxTokens: 2048, logLabel: 'test',
  });
  vi.spyOn(settings, 'getAgentTaskRouterMode').mockReturnValue('frontmatter-override');
  vi.spyOn(usage, 'recordUsage').mockReturnValue(true);
  const calls = join(dir, 'calls');
  fake('codex', cancel ? `
    fs.writeFileSync(${JSON.stringify(calls)}, String(process.pid));
    setTimeout(() => process.exit(2), 10000);
  ` : `
    fs.appendFileSync(${JSON.stringify(calls)}, 'x');
    if (!stdin.includes('seed-found')) reply('WEFTWISE_CALL\\n{"name":"wiki_read","input":{"slug":"demo"}}');
    else reply('WEFTWISE_CALL\\n{"name":"finish","input":{"plan":"ready"}}');
  `);
  try {
    let cancelled = false;
    const run = runAgentLoop({
      skill: {
        id: 'ingest-planner', name: 'Plan', description: '', version: 1,
        tools: ['wiki.read'], canDispatch: [], systemPrompt: 'Plan',
        outputSchema: z.object({ plan: z.string() }),
      },
      ctx: {
        job: {id: 'j', type: 'ingest'}, subject: {id: 's', slug: 'general'},
        emit: vi.fn(), cancelled: () => cancelled, budgetSnapshot: { maxSteps: 3 },
        budget: { assertWithin: vi.fn(), chargeTokens: vi.fn() },
        toolRegistry: { resolve: () => [{
          name: 'wiki.read', description: 'read wiki', sideEffect: 'none', inputSchema: z.object({slug:z.string()}),
          handler: async () => ({ title: 'seed-found' }),
        }] }, overlay: {},
      } as unknown as import('../../agents/types').AgentContext,
      input: { data: 'example' },
    });
    if (cancel) {
      await vi.waitFor(() => expect(existsSync(calls)).toBe(true), { timeout: 3000 });
      const pid = Number(readFileSync(calls, 'utf8'));
      process.kill(pid, 0);
      cancelled = true;
      await expect(run).rejects.toMatchObject({name: 'AgentCancelled'});
      await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/));
      return;
    }
    const result = await run;
    expect(result.output).toEqual({ plan: 'ready' });
    expect(readFileSync(calls, 'utf8')).toBe('xx');
    expect(result.tokensUsed).toBe(28);
    expect(result.cacheHitTokens).toBe(6);
  } finally {
    vi.restoreAllMocks();
  }
});

it.each(['query', 'fix', 'curate'])('%s 通过统一入口执行工具并记录每次 CLI 的总用量', async task => {
  const router = await import('../task-router');
  const usage = await import('../../db/repos/usage-repo');
  const { generateTextWithTools, streamTextWithTools } = await import('../provider-registry');
  vi.spyOn(router, 'resolveTask').mockReturnValue({
    task, profileName: 'local', provider: { provider:'claude-code' },
    model:'default', timeoutMs:5000, maxTokens:1000, logLabel:'test',
  });
  const record = vi.spyOn(usage, 'recordUsage').mockReturnValue(true);
  const execute = vi.fn(async () => 'already-read');
  fake('claude', `
    if (stdin.includes('already-read')) reply('WEFTWISE_TEXT\\nanswer');
    else reply('WEFTWISE_CALL\\n{"name":"read","input":{}}');
  `);
  const opts = {
    system: 'sys', messages: [{role: 'user' as const, content: 'question'}],
    tools: {read: tool({inputSchema:z.object({}), execute})}, maxSteps: 3,
  };
  try {
    const result = task === 'query' ? await collectStreamText(streamTextWithTools(task, opts))
      : await generateTextWithTools(task, opts);
    expect(result.text).toBe('answer');
    expect(execute).toHaveBeenCalledOnce();
    expect(record).toHaveBeenCalledTimes(2);
    for (const [row] of record.mock.calls) {
      expect(row).toMatchObject({task, inputTokens:10, outputTokens:4});
    }
  } finally {
    vi.restoreAllMocks();
  }
});

async function setupRun(provider: typeof providers[number] = 'codex-cli') {
  const registry = await import('../provider-registry');
  const router = await import('../task-router');
  const usage = await import('../../db/repos/usage-repo');
  const settings = await import('../../db/repos/settings-repo');
  const { runAgentLoop } = await import('../../agents/runtime/agent-loop');
  vi.spyOn(router, 'resolveTask').mockImplementation(task => ({
    task, profileName: provider, provider: { provider }, model: 'default',
    timeoutMs: 5000, maxTokens: 2048, logLabel: provider + ':default',
  }));
  vi.spyOn(settings, 'getAgentTaskRouterMode').mockReturnValue('frontmatter-override');
  const record = vi.spyOn(usage, 'recordUsage').mockReturnValue(true);
  const emit = vi.fn();
  const chargeTokens = vi.fn();
  const assertWithin = vi.fn();
  const execute = vi.fn(async () => 'seed-found');
  const marker = join(dir, 'started');
  const mark = `fs.appendFileSync(${JSON.stringify(marker)},'x');`;
  const cancelled = () => existsSync(marker);
  const opts = {
    system: 'sys', messages: [{ role: 'user' as const, content: 'x' }],
    tools: { read: tool({ inputSchema: z.object({}), execute }) }, maxSteps: 3, usageSubjectId: 's',
  };
  const agentOptions = (tools: boolean, cancel = false) => ({
    skill: {
      id:'ingest-planner', name:'Plan', description:'', version:1, tools:tools ? ['wiki.read'] : [],
      canDispatch:[], systemPrompt:'Plan', outputSchema: z.object({ plan:z.string() }),
    },
    ctx: {
      job:{id:'j',type:'ingest'}, subject:{id:'s',slug:'general'}, emit,
      cancelled: cancel ? cancelled : () => false, budgetSnapshot:{maxSteps:3},
      budget:{ assertWithin, chargeTokens }, overlay:{},
      toolRegistry:{ resolve: () => tools ? [{
        name:'wiki.read', description:'read', sideEffect:'none', inputSchema:z.object({slug:z.string()}),
        handler:execute,
      }] : [] },
    } as unknown as import('../../agents/types').AgentContext,
    input: { data:'example' },
  });
  const agent = (tools: boolean, cancel = false) => runAgentLoop(agentOptions(tools, cancel));
  return { registry, agent, agentOptions, record, chargeTokens, execute, emit, opts, mark, marker, cancelled };
}

it('明确标为 commentary 的 Codex 进度消息不能当作最终答复或工具请求', async () => {
  const { registry, opts, execute } = await setupRun();
  fake('codex', `
    emit({type:'item.completed',item:{type:'agent_message',phase:'commentary',text:'WEFTWISE_CALL\\n{"name":"read","input":{}}'}});
    emit({type:'turn.completed',usage:{input_tokens:10,output_tokens:4}});
  `);
  await expect(registry.generateTextWithTools('fix',opts)).rejects.toThrow();
  expect(execute).not.toHaveBeenCalled();
});

it.each(['duplicate','late','normal'])('Codex 轮次开始事件 %s 不能跨轮确认候选工具', async mode => {
  const { registry, opts, execute } = await setupRun();
  fake('codex', `
    if (${mode !== 'late'}) emit({type:'turn.started'});
    if (stdin.includes('seed-found')) reply('WEFTWISE_TEXT\\nanswer');
    else {
      emit({type:'item.completed',item:{type:'agent_message',text:'WEFTWISE_CALL\\n{"name":"read","input":{}}'}});
      if (${mode !== 'normal'}) emit({type:'turn.started'});
      emit({type:'turn.completed',usage:{input_tokens:10,output_tokens:4}});
    }
  `);
  const result = registry.generateTextWithTools('fix',opts);
  if (mode === 'normal') {
    await expect(result).resolves.toEqual({text:'answer'});
    expect(execute).toHaveBeenCalledOnce();
  } else {
    await expect(result).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
  }
});

it('fanout 的逐步实耗抵扣本页预留，第二步不会重复占用预算', async () => {
  const { agentOptions, record } = await setupRun();
  const { createBudgetTracker } = await import('../../agents/runtime/budget');
  const { runPipeline } = await import('../../agents/runtime/orchestrator');
  const { skill, ctx } = agentOptions(true);
  ctx.budgetSnapshot = { maxSteps: 3, maxTokensPerJob: 35, maxParallelSubAgents: 1 };
  ctx.budget = createBudgetTracker(ctx.budgetSnapshot);
  ctx.overlay.snapshot = () => ctx.overlay;
  fake('codex', `
    if (stdin.includes('seed-found')) reply('WEFTWISE_CALL\\n{"name":"finish","input":{"plan":"ready"}}');
    else reply('WEFTWISE_CALL\\n{"name":"wiki_read","input":{"slug":"demo"}}');
  `);
  const output = await runPipeline({
    ctx, initialInput: { pages: ['synthetic'] }, resolveSkill: () => skill,
    steps: [{ kind:'fanout', skillId:skill.id, fromOutput:'pages' }],
  });
  expect(output).toMatchObject({ writerOutputs: [{ plan:'ready' }] });
  expect(record).toHaveBeenCalledTimes(2);
  expect(ctx.budget.tokensUsed).toBe(28);
  await expect(ctx.budget.reserve(7)).resolves.toBeDefined();
});

const readThenInvalid = `
  if (stdin.includes('seed-found')) reply('WEFTWISE_CALL\\n{"name":"unknown","input":{}}');
  else if (stdin.includes('wiki_read')) reply('WEFTWISE_CALL\\n{"name":"wiki_read","input":{"slug":"demo"}}');
  else reply('WEFTWISE_CALL\\n{"name":"read","input":{}}');
`;

it.each(['query','fix','curate','ingest'])('%s 第二步协议失败仍逐步结算且不重复', async task => {
  const { registry, agent, opts, record, execute, chargeTokens } = await setupRun();
  fake('codex', readThenInvalid);
  const run = task === 'ingest' ? agent(true) : task === 'query'
    ? collectStreamText(registry.streamTextWithTools(task, opts))
    : registry.generateTextWithTools(task, opts);
  await expect(run).rejects.toThrow(/工具/);
  expect(execute).toHaveBeenCalledOnce();
  expect(record).toHaveBeenCalledTimes(2);
  for (const [row] of record.mock.calls) {
    expect(row).toMatchObject({ subjectId:'s', inputTokens:10, outputTokens:4 });
  }
  if (task === 'ingest') expect(chargeTokens.mock.calls).toEqual([[14],[14]]);
});

it.each(['agent','fix','agent-error','agent-structured'])('两次轮询之间取消 %s，禁止执行和续步', async mode => {
  const { registry, agent, mark, marker, cancelled, opts, execute, emit } = await setupRun();
  fake('codex', mark + (mode === 'agent-error' ? 'process.exit(3);'
    : mode === 'agent-structured' ? `reply('{"plan":"yes"}')` : readThenInvalid));
  const run = mode === 'fix' ? registry.generateTextWithTools('fix',{...opts, shouldCancel:cancelled})
    : agent(mode !== 'agent-structured',true);
  await expect(run).rejects.toMatchObject({ name:'AgentCancelled' });
  expect(readFileSync(marker,'utf8')).toBe('x');
  expect(execute).not.toHaveBeenCalled();
  expect(emit.mock.calls.map(args => args[0])).not.toContain('agent:run-completed');
});

it.each([13, 14])('前一步消耗 14 tokens，预算 %i 时不再启动第二个 CLI', async maxTokensPerJob => {
  const { agentOptions, mark, marker } = await setupRun();
  const { createBudgetTracker, BudgetExceededError } = await import('../../agents/runtime/budget');
  const { runAgentLoop } = await import('../../agents/runtime/agent-loop');
  const options = agentOptions(true);
  options.ctx.budgetSnapshot = { maxSteps: 3, maxTokensPerJob, maxParallelSubAgents: 1 };
  options.ctx.budget = createBudgetTracker(options.ctx.budgetSnapshot);
  fake('codex', mark + readThenInvalid);
  await expect(runAgentLoop(options)).rejects.toBeInstanceOf(BudgetExceededError);
  expect(readFileSync(marker,'utf8')).toBe('x');
  expect(options.ctx.budget.tokensUsed).toBe(14);
});

describe.each(providers)('%s 结构化失败', provider => {
  const command = provider === 'codex-cli' ? 'codex' : 'claude';
  it.each(['agent','registry'])('%s 两次失败都结算，原文不进错误、事件或日志', async mode => {
    const { registry, agent, record, emit, chargeTokens } = await setupRun(provider);
    const logs = ['warn','error','log'].map(key => vi.spyOn(console, key as 'warn').mockImplementation(() => {}));
    fake(command, `reply('SYNTHETIC_SECRET: invalid json')`);
    const run = mode === 'agent' ? agent(false) : registry.generateStructuredOutput(
      'lint', z.object({plan:z.string()}), 'sys', 'msg', {}, {schemaRetries:1, usageSubjectId:'s'},
    );
    const error = await run.catch(err => err);
    expect(error).toBeInstanceOf(Error);
    expect(JSON.stringify([emit.mock.calls, logs.map(l => l.mock.calls), error, error.message, error.cause?.message]))
      .not.toContain('SYNTHETIC_SECRET');
    expect(record).toHaveBeenCalledTimes(2);
    if (mode === 'agent') expect(chargeTokens.mock.calls).toEqual([[14],[14]]);
  });

  it('重试成功累计 onUsage，校验失败的模型值不进入重试和日志', async () => {
    const { registry, record, mark, marker } = await setupRun(provider);
    const onUsage = vi.fn();
    const warn = vi.spyOn(console,'warn').mockImplementation(() => {});
    fake(command, mark + `
      if (stdin.includes('SYNTHETIC_SECRET')) process.exit(1);
      if (fs.readFileSync(${JSON.stringify(marker)},'utf8').length === 1) reply('{"plan":"SYNTHETIC_SECRET"}');
      else reply('{"plan":"ok"}');
    `);
    const value = await registry.generateStructuredOutput('lint', z.object({plan:z.literal('ok')}),
      'sys','msg',{}, {schemaRetries:1, onUsage});
    expect(value).toEqual({plan:'ok'});
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SYNTHETIC_SECRET');
    expect(onUsage).toHaveBeenCalledWith({inputTokens:20,outputTokens:8});
    expect(record).toHaveBeenCalledTimes(2);
  });
});

it('同名 Codex profile 切换专用身份时隔离终端登录，并保留旧路由的身份', async () => {
  vi.stubEnv('CODEX_HOME', join(dir, 'terminal'));
  vi.stubEnv('HOME', dir);
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  fake('codex', `
    if (args.includes('cli_auth_credentials_store="file"') !== process.env.CODEX_HOME.endsWith('codex-home')) {
      reply('wrong credential store');
    } else reply(process.env.CODEX_HOME);
  `);
  const local: ResolvedTaskRoute = {
    task: 'query', profileName: 'codex', provider: { provider: 'codex-cli' },
    model: 'default', timeoutMs: 5000, maxTokens: 100, logLabel: 'codex',
  };
  const original = getLanguageModel(local);
  const provider = LLMProviderProfileSchema.parse({ provider: 'codex-cli', auth: 'weftwise' });
  const isolated = getLanguageModel({ ...local, provider });
  expect((await generateText({ model: isolated, prompt: 'test' })).text).toBe(join(dir, 'data', 'codex-home'));
  expect((await generateText({ model: original, prompt: 'test' })).text).toBe(join(dir, 'terminal'));
  expect(LLMProviderProfileSchema.safeParse({ provider: 'claude-code', auth: 'weftwise' }).success).toBe(false);
  expect(LLMProviderProfileSchema.safeParse({ provider: 'codex-cli', auth: '/tmp' }).success).toBe(false);
});
