import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 协议用例固定使用测试密钥，不受开发机模型连接影响。
vi.mock('../../llm/config-loader', () => ({ getLLMConfig: () => ({ providers: {} }) }));
vi.mock('../../db/repos/settings-repo', () => ({
  getWebSearchConfig: vi.fn(),
}));

import { getWebSearchConfig } from '../../db/repos/settings-repo';
import { isWebSearchConfigured, webSearch, extractContent } from '../web-search';

const cfg = getWebSearchConfig as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  cfg.mockReset();
  vi.restoreAllMocks();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('web-search', () => {
  it('isWebSearchConfigured false when apiKey empty/whitespace', () => {
    cfg.mockReturnValue({ provider: 'tavily', apiKey: '   ', maxResults: 5 });
    expect(isWebSearchConfigured()).toBe(false);
  });

  it('isWebSearchConfigured true when apiKey present', () => {
    cfg.mockReturnValue({ provider: 'tavily', apiKey: 'tvly-x', maxResults: 5 });
    expect(isWebSearchConfigured()).toBe(true);
  });

  it('webSearch throws LLMConfigError when not configured', async () => {
    cfg.mockReturnValue({ provider: 'tavily', apiKey: '', maxResults: 5 });
    await expect(webSearch('q')).rejects.toThrow(/configured/i);
  });

  it('webSearch maps Tavily results to {title,url,snippet}', async () => {
    cfg.mockReturnValue({ provider: 'tavily', apiKey: 'tvly-x', maxResults: 3 });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [
          { title: 'T1', url: 'https://a.com/x', content: 'snippet-1', raw_content: 'full-1' },
          { title: 'T2', url: 'https://b.com/y', content: 'snippet-2' },
          { title: 'no-url', content: 'drop-me' },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const out = await webSearch('hello');
    expect(out).toEqual([
      { title: 'T1', url: 'https://a.com/x', snippet: 'snippet-1' },
      { title: 'T2', url: 'https://b.com/y', snippet: 'snippet-2' },
    ]);
    // 请求体带 api_key/query/max_results
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    expect(body).toMatchObject({ api_key: 'tvly-x', query: 'hello', max_results: 3 });
  });

  it('webSearch throws on non-ok HTTP', async () => {
    cfg.mockReturnValue({ provider: 'tavily', apiKey: 'tvly-x', maxResults: 3 });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429, json: async () => ({}) }));
    await expect(webSearch('q')).rejects.toThrow(/429/);
  });

  it('webSearch 响应调用方 abort signal', async () => {
    cfg.mockReturnValue({ provider: 'tavily', apiKey: 'tvly-x', maxResults: 3 });
    let capturedSignal: AbortSignal | undefined;
    let rejectFetch: ((error: Error) => void) | undefined;
    vi.stubGlobal('fetch', vi.fn((_url, init: RequestInit) => {
      capturedSignal = init.signal as AbortSignal;
      return new Promise((_resolve, reject) => {
        rejectFetch = reject;
      });
    }));

    const controller = new AbortController();
    const promise = webSearch('q', controller.signal);
    expect(capturedSignal?.aborted).toBe(false);

    controller.abort();
    const signalWasAborted = capturedSignal?.aborted;
    const error = new Error('external abort');
    error.name = 'AbortError';
    rejectFetch?.(error);
    await expect(promise).rejects.toBe(error);
    expect(signalWasAborted).toBe(true);
  });

  it('extractContent maps raw_content and drops empties', async () => {
    cfg.mockReturnValue({ provider: 'tavily', apiKey: 'tvly-x', maxResults: 3 });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [
          { url: 'https://a.com/x', raw_content: 'FULL TEXT' },
          { url: 'https://b.com/y', raw_content: '' },
        ],
      }),
    }));
    const out = await extractContent(['https://a.com/x', 'https://b.com/y']);
    expect(out).toEqual([{ url: 'https://a.com/x', content: 'FULL TEXT' }]);
  });

  it('extractContent returns [] for empty urls without calling fetch', async () => {
    cfg.mockReturnValue({ provider: 'tavily', apiKey: 'tvly-x', maxResults: 3 });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await extractContent([])).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

const query = '上海 & AI + #1';
const key = 'test-only-key';
const link = 'https://example.org/a?b=2';
const bearer = { Authorization: 'Bearer ' + key };

const cases = [
  {
    provider: 'tavily', url: 'https://api.tavily.com/search',
    headers: {}, body: { query, api_key: key, max_results: 1, search_depth: 'basic' },
    wrap: (rows: unknown[]) => ({ results: rows }),
    row: { title: 'A', url: link, content: '摘录', raw_content: '不返回全文' },
  },
  {
    provider: 'deepseek', url: 'https://api.deepseek.com/v1/tools/search',
    headers: bearer, body: { type: 'text', query, count: 1, need_content: false },
    wrap: (rows: unknown[]) => ({ type: 'text', results: rows }),
    row: { title: 'A', url: link, summary: '摘录', snippet: '短', content: '不返回全文' },
  },
  {
    provider: 'brave', url: 'https://api.search.brave.com/res/v1/web/search',
    headers: { 'X-Subscription-Token': key }, body: undefined,
    wrap: (rows: unknown[]) => ({ web: { results: rows } }),
    row: { title: 'A', url: link, description: '摘录' },
  },
  {
    provider: 'exa', url: 'https://api.exa.ai/search',
    headers: { 'x-api-key': key }, body: { query, numResults: 1, contents: { highlights: true } },
    wrap: (rows: unknown[]) => ({ results: rows }),
    row: { title: 'A', url: link, highlights: [' 摘录 ', '', null, '第二段'] },
  },
  {
    provider: 'serper', url: 'https://google.serper.dev/search',
    headers: { 'X-API-KEY': key }, body: { q: query, num: 1 },
    wrap: (rows: unknown[]) => ({ organic: rows }),
    row: { title: 'A', link, snippet: '摘录' },
  },
  {
    provider: 'bocha', url: 'https://api.bochaai.com/v1/web-search',
    headers: bearer, body: { query, count: 1, freshness: 'noLimit', summary: true },
    wrap: (rows: unknown[]) => ({ code: 200, data: { webPages: { value: rows } } }),
    row: { name: 'A', url: link, summary: '摘录', snippet: '短' },
  },
  {
    provider: 'zhipu', url: 'https://open.bigmodel.cn/api/paas/v4/web_search',
    headers: bearer, body: { search_engine: 'search_std', search_query: query, count: 1, search_intent: false },
    wrap: (rows: unknown[]) => ({ search_result: rows }),
    row: { title: 'A', link, content: '摘录' },
  },
];

describe.each(cases)('$provider 搜索协议', ({ provider, url, headers, body, wrap, row }) => {
  beforeEach(() => cfg.mockReturnValue({ provider, apiKey: key, maxResults: 1 }));

  it('只请求指定服务，保留顺序，丢弃无效链接后再截断', async () => {
    const invalid = ['javascript:alert(1)', '无协议', 'file:///tmp', 'https://user:pass@example.org']
      .map(value => ({ url: value, link: value }));
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(wrap([
      null, ...invalid, row, { ...row, title: 'B', name: 'B', url: link + '1', link: link + '1' },
    ])));
    vi.stubGlobal('fetch', fetchMock);
    expect(await webSearch(query)).toEqual([
      { title: 'A', url: link, snippet: provider === 'exa' ? '摘录\n第二段' : '摘录' },
    ]);
    expect(fetchMock).toHaveBeenCalledOnce();
    const [endpoint, init] = fetchMock.mock.calls[0];
    const target = new URL(String(endpoint));
    expect(target.origin + target.pathname).toBe(url);
    expect(target.href).not.toContain(key);
    expect(init).toMatchObject({ method: body ? 'POST' : 'GET', redirect: 'error', headers });
    if (body) {
      expect(JSON.parse(String(init?.body))).toEqual(body);
    } else {
      expect(init?.body).toBeUndefined();
      expect(Object.fromEntries(target.searchParams)).toEqual({ q: query, count: '1', text_decorations: 'false' });
    }
  });

  it('空结果不换服务，对非 Tavily 来源不发起取文请求', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json(wrap([])));
    vi.stubGlobal('fetch', fetchMock);
    expect(await webSearch(query)).toEqual([]);
    if (provider !== 'tavily') expect(await extractContent([link])).toEqual([]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

it.each(cases.filter(c => ['deepseek', 'bocha'].includes(c.provider)))('$provider 长摘要为空时使用短摘要', async ({ provider, wrap, row }) => {
  cfg.mockReturnValue({ provider, apiKey: key, maxResults: 3 });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(wrap([{ ...row, summary: ' ' }]))));
  expect(await webSearch(query)).toEqual([{ title: 'A', url: link, snippet: '短' }]);
});

it('第三方错误和错误正文不进入日志，不跨服务重试', async () => {
  cfg.mockReturnValue({ provider: 'bocha', apiKey: key, maxResults: 3 });
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ code: 403, msg: key, data: { webPages: { value: [] } } }))
    .mockRejectedValueOnce(new Error(key))
    .mockResolvedValueOnce(new Response(key))
    .mockResolvedValueOnce(new Response(key, { status: 401 }));
  vi.stubGlobal('fetch', fetchMock);
  for (const msg of ['Invalid bocha search response', 'Web search request failed', 'Invalid web search JSON', 'Web search HTTP 401']) {
    await expect(webSearch(query)).rejects.toThrow(new Error(msg));
  }
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

it('已取消不发请求，8 秒超时会中断实际请求', async () => {
  cfg.mockReturnValue({ provider: 'deepseek', apiKey: key, maxResults: 5 });
  const fetchMock = vi.fn((_url, init: RequestInit) => new Promise((_, reject) => {
    init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
  }));
  vi.stubGlobal('fetch', fetchMock);
  await expect(webSearch(query, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetchMock).not.toHaveBeenCalled();
  vi.useFakeTimers();
  try {
    const result = expect(webSearch(query)).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(8000);
    await result;
    expect(fetchMock).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
