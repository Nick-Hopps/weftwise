import { getWebSearchConfig } from '../db/repos/settings-repo';
import { resolveSearchCredentials } from './web-search-accounts';
import { LLMConfigError } from '../llm/errors';
import { isWebUrl, searchRequest, searchResults, type SearchRequest } from './web-search-providers';

export type { WebSearchResult } from './web-search-providers';

const SEARCH_TIMEOUT_MS = 8000;

export function isWebSearchConfigured(): boolean {
  return !!resolveSearchCredentials(getWebSearchConfig()).apiKey;
}

/** 一批核查请求共用同一份配置。调用方只需记录服务名，密钥不进入证据或断点。 */
export function createWebSearchClient() {
  const config = getWebSearchConfig();
  const { provider, maxResults } = config;
  const { apiKey } = resolveSearchCredentials(config);
  return {
    provider,
    async search(query: string, signal?: AbortSignal) {
      if (!apiKey) throw new LLMConfigError('Web search is not configured (empty apiKey)');
      const request = searchRequest(provider, query, apiKey, maxResults);
      return searchResults(provider, await fetchJson(request, signal), maxResults);
    },
  };
}

export async function webSearch(query: string, abortSignal?: AbortSignal) {
  return createWebSearchClient().search(query, abortSignal);
}

/** 仅 Tavily 核查引用可取全文。切换服务或移除密钥后保留原搜索摘要。 */
export async function extractContent(
  urls: string[],
): Promise<Array<{ url: string; content: string }>> {
  const cfg = getWebSearchConfig();
  if (cfg.provider !== 'tavily' || !cfg.apiKey.trim()) return [];
  const requested = new Set(urls.filter(isWebUrl));
  if (!requested.size) return [];
  const res = await fetchJson({
    url: 'https://api.tavily.com/extract',
    body: { api_key: cfg.apiKey, urls: [...requested] },
  }) as { results?: Array<Record<string, unknown>> };

  const rows = Array.isArray(res?.results) ? res.results : [];
  return rows
    .map((r) => ({
      url: typeof r?.url === 'string' ? r.url : '',
      content: typeof r?.raw_content === 'string' ? r.raw_content : '',
    }))
    .filter((r) => requested.has(r.url) && r.content.trim().length > 0);
}

async function fetchJson({ url, headers, body }: SearchRequest, abortSignal?: AbortSignal): Promise<unknown> {
  const ctrl = new AbortController();
  const abortFromCaller = () => ctrl.abort(abortSignal?.reason);
  abortSignal?.throwIfAborted();
  abortSignal?.addEventListener('abort', abortFromCaller, { once: true });
  const timer = setTimeout(() => ctrl.abort(), SEARCH_TIMEOUT_MS);
  try {
    const resp = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: { Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: ctrl.signal,
    }).catch(error => {
      if (ctrl.signal.aborted) throw error;
      // fetch 可能在异常中附上 URL 或请求头，不能带入任务日志。
      throw new Error('Web search request failed');
    });
    if (!resp.ok) throw new Error(`Web search HTTP ${resp.status}`);
    try {
      return await resp.json();
    } catch (error) {
      if (ctrl.signal.aborted) throw error;
      throw new Error('Invalid web search JSON');
    }
  } finally {
    clearTimeout(timer);
    abortSignal?.removeEventListener('abort', abortFromCaller);
  }
}
