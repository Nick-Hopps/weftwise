import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { POST, PATCH } from '../route';

const prepare = vi.fn();
const fold = vi.fn();
const prompt = vi.fn<(input: unknown) => string>().mockReturnValue('test');
const card = { id: 'c', updatedAt: '2026-12-17T00:12:14.000Z', pageSlug: 'page', quote: '选区', section: null };
const finalize = vi.fn().mockReturnValue({ imageQueued: false });
const fail = vi.fn();
const stream = vi.fn();
vi.mock('@/server/middleware/auth', () => ({ requireAuth: () => null, requireCsrf: () => null }));
const mockStart = vi.hoisted(() => vi.fn<() => string | undefined>().mockReturnValue('初学者'));
vi.mock('@/server/db/repos/profiles-repo', () => ({ getTeachingStart: mockStart }));
const subject = vi.hoisted(() => ({ id: 's', description: '手填简介', descriptionGenerated: false }));
vi.mock('@/server/middleware/subject', () => ({
  resolveSubjectFromRequest: () => ({ subject }),
}));
vi.mock('@/server/db/repos/settings-repo', () => ({ getWikiLanguage: () => 'zh' }));
vi.mock('@/server/db/repos/explain-cards-repo', () => ({
  getCard: () => card,
  setPageCollapsed: (...args: unknown[]) => fold(...args),
}));
vi.mock('@/server/services/explain-card-service', () => ({
  prepareExplainCard: (...args: unknown[]) => {
    prepare(...args);
    return { card };
  },
  finalizeExplainCard: (data: unknown) => finalize(data),
  failExplainCard: (id: string, generation: string) => fail(id, generation),
}));
vi.mock('@/server/llm/prompts/explain-card-prompt', () => ({
  EXPLAIN_CARD_SYSTEM_PROMPT: 'test',
  buildExplainCardUserPrompt: (input: unknown) => prompt(input),
}));
vi.mock('@/server/llm/provider-registry', () => ({
  streamTextResponse: (...args: unknown[]) => stream(...args),
}));

it.each(['abort', 'error', 'truncated', 'finish'])('解释卡片收到部分正文后 %s', async (terminal) => {
  vi.clearAllMocks();
  stream.mockReturnValue({
    textStream: ['half'],
    fullStream: (async function* () {
      yield { type: 'text-delta', text: 'half' };
      if (terminal !== 'truncated') yield { type: terminal, finishReason: 'stop', error: new Error('failure') };
    })(),
  });
  const res = await POST(
    new NextRequest('http://localhost/api/explain-cards', {
      method: 'POST',
      body: JSON.stringify({
        pageSlug: 'page',
        selection: {
          quote: '选区',
          section: null,
          blockStart: 0,
          blockEnd: 2,
        },
      }),
    }),
  );
  const sse = await res.text();
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ readerContext: '初学者' }));
  expect(mockStart).toHaveBeenCalledWith('local', 's');
  expect(sse).toContain('event: delta');
  if (terminal === 'finish') {
    expect(sse).toContain('event: done');
    expect(finalize).toHaveBeenCalledWith(expect.objectContaining({ fullText: 'half', generation: card.updatedAt }));
    expect(fail).not.toHaveBeenCalled();
  } else {
    expect(sse).toContain('event: error');
    expect(sse).not.toContain('event: done');
    expect(fail).toHaveBeenCalledWith('c', card.updatedAt);
    expect(finalize).not.toHaveBeenCalled();
  }
});

const makeRequest = (body: object, method = 'POST', signal?: AbortSignal) =>
  new NextRequest('http://localhost/api/explain-cards', {
    method,
    body: JSON.stringify({ pageSlug: 'page', ...body }),
    signal,
  });

it('重试只传卡片 ID，拒绝混入替换选区', async () => {
  vi.clearAllMocks();
  stream.mockReturnValue({
    fullStream: (async function* () {
      yield { type: 'text-delta', text: 'ok' };
      yield { type: 'finish', finishReason: 'stop' };
    })(),
  });
  const res = await POST(makeRequest({ retryCardId: 'c' }));
  expect(res.status).toBe(200);
  expect(await res.text()).toContain('event: done');
  expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ id: 's' }), 'page', { retryCardId: 'c' });
  const mixed = await POST(
    makeRequest({ retryCardId: 'c', selection: { quote: 'x', section: null, blockStart: 0, blockEnd: 1 } }),
  );
  expect(mixed.status).toBe(400);
  expect(stream).toHaveBeenCalledTimes(1);
});

it.each(['request', 'reader'])('主动中止 %s 立即停止模型、只标记一次失败，旧流不得覆盖重试', async (mode) => {
  vi.clearAllMocks();
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  stream.mockReturnValue({
    fullStream: (async function* () {
      yield { type: 'text-delta', text: 'first' };
      await delayed;
      yield { type: 'finish', finishReason: 'stop' };
    })(),
  });
  const controller = new AbortController();
  const res = await POST(
    makeRequest(
      { selection: { quote: 'x', section: null, blockStart: 0, blockEnd: 1 } },
      'POST',
      controller.signal,
    ),
  );
  const reader = res.body!.getReader();
  await reader.read();
  await reader.read();
  if (mode === 'request') controller.abort();
  else await reader.cancel();
  const signal = stream.mock.calls[0][3] as AbortSignal;
  const failedImmediately = fail.mock.calls.length;
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(signal.aborted).toBe(true);
  expect(failedImmediately).toBe(1);
  expect(fail).toHaveBeenCalledTimes(1);
  expect(fail).toHaveBeenCalledWith('c', card.updatedAt);
  expect(finalize).not.toHaveBeenCalled();
});

it('批量收起只按服务端解析的主题和页面一次更新', async () => {
  const res = await PATCH(makeRequest({ collapsed: true }, 'PATCH'));
  expect(res.status).toBe(200);
  expect(fold).toHaveBeenCalledWith('s', 'page', true);
  expect((await PATCH(makeRequest({ collapsed: 'true' }, 'PATCH'))).status).toBe(400);
  expect(fold).toHaveBeenCalledTimes(1);
});

it.each(['unknown', 'length', 'content-filter'])(
  '模型仅返回半段文本并以 %s 结束，不能写成可并入的卡片',
  async (finishReason) => {
    vi.clearAllMocks();
    stream.mockReturnValue({
      fullStream: (async function* () {
        yield { type: 'text-delta', text: 'partial' };
        yield { type: 'finish', finishReason };
      })(),
    });
    const res = await POST(makeRequest({ retryCardId: 'c' }));
    const sse = await res.text();
    expect(sse).toContain('event: error');
    expect(sse).not.toContain('event: done');
    expect(fail).toHaveBeenCalledWith('c', card.updatedAt);
    expect(finalize).not.toHaveBeenCalled();
  },
);

it('解释卡把原始正文指纹交给锚点校验', async () => {
  const selection = { quote: 'x', section: null, blockStart: 0, blockEnd: 1, sourceVersion: 'b'.repeat(64) };
  const response = await POST(makeRequest({ selection }));
  expect(response.status).toBe(200);
  expect(prepare).toHaveBeenCalledWith(expect.any(Object), 'page', selection);
  await response.text();
});

it.each([true, false])('起点留空时解释卡片不使用描述，自动生成 %s', async generated => {
  mockStart.mockReturnValueOnce(undefined);
  subject.descriptionGenerated = generated;
  prompt.mockClear();
  stream.mockReturnValue({ fullStream: (async function* () {
    yield { type: 'text-delta', text: '说明' };
    yield { type: 'finish', finishReason: 'stop' };
  })() });
  try {
    const res = await POST(makeRequest({ selection: { quote: '选区', section: null, blockStart: 0, blockEnd: 2 } }));
    await res.text();
    expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ readerContext: undefined }));
  } finally {
    subject.descriptionGenerated = false;
  }
});
