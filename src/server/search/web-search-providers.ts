import type { WebSearchProvider } from '@/lib/contracts';

type JsonObject = Record<string, unknown>;

export interface SearchRequest {
  url: string;
  headers?: Record<string, string>;
  body?: JsonObject;
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

interface SearchAdapter {
  request(query: string, apiKey: string, count: number): SearchRequest;
  rows(data: JsonObject): unknown;
  hit(row: JsonObject): WebSearchResult;
}

function object(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function bearer(apiKey: string) {
  return { Authorization: `Bearer ${apiKey}` };
}

const providers: Record<WebSearchProvider, SearchAdapter> = {
  tavily: {
    request: (query, apiKey, count) => ({
      url: 'https://api.tavily.com/search',
      body: { api_key: apiKey, query, max_results: count, search_depth: 'basic' },
    }),
    rows: data => data.results,
    hit: row => ({ title: text(row.title), url: text(row.url), snippet: text(row.content) }),
  },
  deepseek: {
    request: (query, apiKey, count) => ({
      url: 'https://api.deepseek.com/v1/tools/search',
      headers: bearer(apiKey),
      body: { type: 'text', query, count, need_content: false },
    }),
    rows: data => data.results,
    hit: row => ({ title: text(row.title), url: text(row.url), snippet: text(row.summary) || text(row.snippet) }),
  },
  brave: {
    request: (query, apiKey, count) => ({
      url: 'https://api.search.brave.com/res/v1/web/search?' +
        new URLSearchParams({ q: query, count: String(count), text_decorations: 'false' }),
      headers: { 'X-Subscription-Token': apiKey },
    }),
    rows: data => data.web == null && data.query ? [] : object(data.web).results,
    hit: row => ({ title: text(row.title), url: text(row.url), snippet: text(row.description) }),
  },
  exa: {
    request: (query, apiKey, count) => ({
      url: 'https://api.exa.ai/search',
      headers: { 'x-api-key': apiKey },
      body: { query, numResults: count, contents: { highlights: true } },
    }),
    rows: data => data.results,
    hit: row => ({
      title: text(row.title),
      url: text(row.url),
      snippet: Array.isArray(row.highlights) ? row.highlights.map(text).filter(Boolean).join('\n') : '',
    }),
  },
  serper: {
    request: (query, apiKey, count) => ({
      url: 'https://google.serper.dev/search',
      headers: { 'X-API-KEY': apiKey },
      body: { q: query, num: count },
    }),
    rows: data => data.organic == null && data.searchParameters ? [] : data.organic,
    hit: row => ({ title: text(row.title), url: text(row.link), snippet: text(row.snippet) }),
  },
  bocha: {
    request: (query, apiKey, count) => ({
      url: 'https://api.bochaai.com/v1/web-search',
      headers: bearer(apiKey),
      body: { query, count, summary: true, freshness: 'noLimit' },
    }),
    rows: data => {
      if (data.code != null && Number(data.code) !== 200) return;
      return object(object(data.data).webPages).value;
    },
    hit: row => ({ title: text(row.name), url: text(row.url), snippet: text(row.summary) || text(row.snippet) }),
  },
  zhipu: {
    request: (query, apiKey, count) => ({
      url: 'https://open.bigmodel.cn/api/paas/v4/web_search',
      headers: bearer(apiKey),
      body: { search_engine: 'search_std', search_query: query, search_intent: false, count },
    }),
    rows: data => data.search_result,
    hit: row => ({ title: text(row.title), url: text(row.link), snippet: text(row.content) }),
  },
};

export function searchRequest(provider: WebSearchProvider, query: string, apiKey: string, count: number) {
  return providers[provider].request(query, apiKey, count);
}

export function isWebUrl(value: string): boolean {
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password;
}

export function searchResults(provider: WebSearchProvider, response: unknown, count: number): WebSearchResult[] {
  const adapter = providers[provider];
  const data = object(response);
  const rows = adapter.rows(data);
  if (data.error || !Array.isArray(rows)) throw new Error(`Invalid ${provider} search response`);
  const results: WebSearchResult[] = [];
  for (const row of rows) {
    const hit = adapter.hit(object(row));
    if (!isWebUrl(hit.url)) continue;
    results.push(hit);
    if (results.length >= count) break;
  }
  return results;
}
