import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const runAgentLoop = vi.fn();
const isWebSearchConfigured = vi.fn();
const webSearch = vi.fn();
const searchProvider = vi.fn();

vi.mock('../agent-loop', () => ({ runAgentLoop: (o: unknown) => runAgentLoop(o) }));
vi.mock('../../../search/web-search', () => ({
  isWebSearchConfigured: () => isWebSearchConfigured(),
  createWebSearchClient: () => ({ provider: searchProvider(), search: webSearch }),
}));

import { runPageVerification } from '../verify-page';
import { searchResults } from '../../../search/web-search-providers';
import { parseFrontmatter } from '../../../wiki/frontmatter';
import type { AgentContext, CitedSource } from '../../types';
import { AgentCancelled } from '../errors';
import { BudgetExceededError } from '../budget';

const PAGE_MD = `---\ntitle: Quicksort\ncreated: '2026-01-01'\nupdated: '2026-01-01'\ntags: []\nsources: []\n---\n\nBody prose.\n\n> [!example] 例题\n> Quicksort was invented in 1959.\n`;

function baseInput(overrides: object = {}) {
  return {
    slug: 'quicksort',
    subjectSlug: 'general',
    content: PAGE_MD,
    existingPages: [{ slug: 'quicksort' }],
    relevantChunks: [],
    languageDirective: '',
    ...overrides,
  };
}

function makeCtx() {
  return {
    emit: vi.fn(),
    citedSources: new Map<string, CitedSource>(),
  } as unknown as AgentContext;
}

const resolveSkill = (id: string) => ({ id, name: id }) as never;

beforeEach(() => {
  runAgentLoop.mockReset();
  isWebSearchConfigured.mockReset();
  webSearch.mockReset();
  searchProvider.mockReturnValue('tavily');
});
afterEach(() => vi.clearAllMocks());

describe('runPageVerification', () => {
  it.each([
    '~~~figure\ncaption: 轨迹\nfallback: [材料](https://example.org/new)\n---\n1. 图线\n~~~',
    '~~~figure\nwhy: 练习\n---\n1. 图线\n~~~',
    '[unused]: https://example.org/a',
    '[^a]: 说明',
  ])('图位退化后为空、无可见正文或产生无据链接则保留草稿 %s', async content => {
    isWebSearchConfigured.mockReturnValue(false);
    runAgentLoop.mockResolvedValue({ output: { content } });
    const r = await runPageVerification({ resolveSkill, ctx: makeCtx(), input: baseInput() });
    expect(r.output).toMatchObject({ content: PAGE_MD });
  });

  it.each(['  ', '[材料](https://example.org/new)'])('缺少可保留的原稿时不传回空页 %s', async content => {
    isWebSearchConfigured.mockReturnValue(false);
    runAgentLoop.mockResolvedValue({ output: { content } });
    await expect(runPageVerification({ resolveSkill, ctx: makeCtx(), input: baseInput({ content: undefined }) }))
      .rejects.toThrow(/no article/i);
  });

  it.each(['[unused]: https://example.org/a', '[^a]: 说明', '~~~figure\nwhy: 理由\n~~~', '  '])(
    '原稿缺少可见内容时不发送成功保留事件 %s', async content => {
      isWebSearchConfigured.mockReturnValue(false);
      runAgentLoop.mockResolvedValue({ output: { content: ' ' } });
      const ctx = makeCtx();
      await expect(runPageVerification({ resolveSkill, ctx, input: baseInput({ content }) })).rejects.toThrow(/no article/i);
      expect(ctx.emit).not.toHaveBeenCalledWith('ingest:verify', expect.anything(), expect.anything());
    },
  );

  it('不可用网址不算命中，未被正文引用的定义不算引用', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const claims = ['bad', 'good'].map(query => ({ excerpt: 't', reason: 'r', query }));
    webSearch.mockImplementation(async q => [{ url: q === 'bad' ? 'not-a-url' : 'https://example.org/a', title: 't', snippet: 's' }]);
    runAgentLoop.mockResolvedValueOnce({ output: { doubtfulClaims: claims } })
      .mockResolvedValueOnce({ output: { content: PAGE_MD + '\n\n[unused]: https://example.org/a',
        citedSources: [{ url: 'not-a-url' }] } });
    const ctx = makeCtx();
    const r = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect((r.output as { content: string }).content).not.toContain('not-a-url');
    expect(ctx.citedSources?.size).toBe(0);
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({ matched: 1, cited: 0 }));
  });

  it('自检响应缺正文时保留用量并告警，没有原稿可用时仍抛错', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    const usage = { runId: 'completed', tokensUsed: 81, stepCount: 2, cacheHitTokens: 25 };
    runAgentLoop.mockResolvedValue({ ...usage, output: {} });
    const ctx = makeCtx();
    const result = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(result).toMatchObject({ ...usage, output: { content: PAGE_MD } });
    expect(ctx.emit).toHaveBeenCalledWith('ingest:warn', expect.any(String), expect.anything());
    await expect(runPageVerification({ resolveSkill, ctx, input: baseInput({ content: undefined }) }))
      .rejects.toThrow('Self-check returned no article');
  });

  it('局部证据只报告检索范围，引用数量不当作修正次数', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const hit = { url: 'https://example.org/record', title: '材料', snippet: '依据' };
    const claims = ['a', 'a', 'b', 'c', 'd'].map(query => ({ excerpt: '1959', query, reason: 'date' }));
    runAgentLoop.mockResolvedValueOnce({ output: { doubtfulClaims: claims } })
      .mockResolvedValueOnce({ output: { content: PAGE_MD, citedSources: [hit] } });
    webSearch.mockResolvedValueOnce([hit]).mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('offline'));
    const ctx = makeCtx();
    await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    const results = vi.mocked(ctx.emit).mock.calls.filter(([type]) => type === 'ingest:verify');
    expect(results).toHaveLength(1);
    expect(results[0][1]).not.toMatch(/verified/i);
    expect(results[0][2]).toEqual({
      slug: 'quicksort', outcome: 'searched', flagged: 5, searched: 3, matched: 1, cited: 1,
    });
  });

  it.each(['self', 'not-selected', 'unverified'] as const)('未获得外证时给出准确的最终状态 %s', async outcome => {
    isWebSearchConfigured.mockReturnValue(outcome === 'not-selected');
    if (outcome === 'unverified') runAgentLoop.mockRejectedValueOnce(new Error('offline'));
    else runAgentLoop.mockResolvedValueOnce({ output: { doubtfulClaims: [], content: PAGE_MD } });
    const ctx = makeCtx();
    await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), { slug: 'quicksort', outcome });
    expect(webSearch).not.toHaveBeenCalled();
    expect(runAgentLoop).toHaveBeenCalledTimes(1);
  });

  it('只收本页召回且被采用的链接，沿用检索标题并恢复模型篡改的来源', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const ctx = makeCtx();
    const searchHit = { url: 'https://example.org/record', title: '档案', snippet: '原材料' };
    webSearch.mockResolvedValue([searchHit, { ...searchHit, url: 'https://example.org/unused' }]);
    const url = 'https://example.org/invented';
    const content = PAGE_MD.replace('sources: []', 'sources: [original]');
    const changed = content.replace('[original]', '[' + url + ']').replace('Body prose.', '已修订。');
    runAgentLoop
      .mockResolvedValueOnce({ output: { doubtfulClaims: [{ excerpt: '1959', query: 'year', reason: 'date' }] } })
      .mockResolvedValueOnce({ output: { content: changed, citedSources: [
        { url, title: '杜撰' }, { url: searchHit.url, title: '假标题' }, searchHit,
      ] } });
    const out = await runPageVerification({ resolveSkill, ctx, input: baseInput({ content }) });
    const result = parseFrontmatter((out.output as { content: string }).content);
    expect(result.data.sources).toEqual(['original', searchHit.url]);
    expect(result.body).toContain('已修订。');
    expect([...ctx.citedSources!.values()]).toEqual([{
      provider: 'tavily', url: searchHit.url, title: '档案', citedBy: ['quicksort'], fallbackContent: '原材料',
    }]);
  });

  it('核查回包漏掉页头时沿用草稿元数据，补来源也保留自定义字段', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const content = PAGE_MD.replace('sources: []', 'sources: [local]\nreader_note: keep');
    const hit = { url: 'https://example.org/record', title: '来源名', snippet: '摘录' };
    webSearch.mockResolvedValue([hit]);
    runAgentLoop.mockResolvedValueOnce({ output: { doubtfulClaims: [{ excerpt: '1959', query: 'q', reason: 'r' }] } })
      .mockResolvedValueOnce({ output: { content: '准确正文。', citedSources: [hit] } });
    const out = await runPageVerification({ resolveSkill, ctx: makeCtx(), input: baseInput({ content }) });
    const updated = (out.output as { content: string }).content;
    expect(updated).toContain('reader_note: keep');
    expect(parseFrontmatter(updated).data).toMatchObject({ title: 'Quicksort', sources: ['local', hit.url] });
    expect(parseFrontmatter(updated).body.trim()).toBe('准确正文。');
  });

  it.each([true, false])('拒绝模型新增且无法在本页佐证的正文引用，联网为 %s', async web => {
    isWebSearchConfigured.mockReturnValue(web);
    webSearch.mockResolvedValue([{ url: 'https://example.org/a', title: '材料', snippet: '1959' }]);
    const original = PAGE_MD + '\n[原文](https://example.org/old)\n';
    for (const extra of ['[伪](https://example.org/new)', '[伪][xx]\n\n[xx]: //example.org/new', 'https://example.org/new']) {
      if (web) {
        runAgentLoop.mockResolvedValueOnce({ output: { doubtfulClaims: [{ excerpt: '1959', query: 'year', reason: 'r' }] } });
      }
      runAgentLoop.mockResolvedValueOnce({ output: {
        action: 'update', path: 'wiki/general/quicksort.md', content: original + extra,
        citedSources: [{ url: 'https://example.org/a', title: '材料' }],
      } });
      const ctx = makeCtx();
      const out = await runPageVerification({ resolveSkill, ctx, input: baseInput({ content: original }) });
      expect((out.output as { content: string }).content).toBe(original);
      if (web) expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), {
        slug: 'quicksort', outcome: 'unverified', flagged: 1, searched: 1, matched: 1, cited: 0,
      });
      expect(ctx.citedSources!.size).toBe(0);
      expect(ctx.emit).toHaveBeenCalledWith('ingest:warn', expect.any(String), expect.objectContaining({ slug: 'quicksort' }));
    }
  });

  it('保留原链接与代码中的 URL，识别本页证据对应的新增正文引用', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const hit = { url: 'https://example.org/e', title: '档案', snippet: '依据' };
    const original = PAGE_MD + '[原始](https://example.org/old)\n';
    const changed = original + '\n[档案](https://example.org/e) 和 `https://example.org/code`\n\n![本地图](/api/assets/a/b.jpg)\n';
    runAgentLoop.mockResolvedValueOnce({ output: { doubtfulClaims: [{ excerpt: '1959', query: 'year', reason: 'r' }] } })
      .mockResolvedValueOnce({ output: { content: changed, citedSources: [] } });
    webSearch.mockResolvedValue([hit]);
    const out = await runPageVerification({ resolveSkill, ctx: makeCtx(), input: baseInput({ content: original }) });
    const page = parseFrontmatter((out.output as { content: string }).content);
    expect(page.body).toContain('[档案]');
    expect(page.body).toContain('https://example.org/code');
    expect(page.body).toContain('![本地图]');
    expect(page.data.sources).toEqual([hit.url]);
  });

  it('同一检索词多余空白不会导致证据丢失或重复查询', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const claim = { excerpt: '1959', query: ' year ', reason: 'date' };
    runAgentLoop.mockResolvedValueOnce({ output: { doubtfulClaims: [claim, claim] } })
      .mockResolvedValueOnce({ output: { content: PAGE_MD, citedSources: [] } });
    webSearch.mockResolvedValue([{ url: 'https://example.org/a', title: '材料', snippet: '1959' }]);
    await runPageVerification({ resolveSkill, ctx: makeCtx(), input: baseInput() });
    expect(webSearch).toHaveBeenCalledTimes(1);
    expect(webSearch).toHaveBeenCalledWith('year');
    expect(runAgentLoop.mock.calls[1][0].skill.id).toBe('ingest-verifier-apply');
  });

  it.each([true, false])('没有有效新引用时也不允许核查模型另写来源，联网为 %s', async (web) => {
    isWebSearchConfigured.mockReturnValue(web);
    if (web) {
      runAgentLoop.mockResolvedValueOnce({ output: { doubtfulClaims: [{ excerpt: '1959', query: 'year', reason: 'date' }] } });
      webSearch.mockResolvedValue([{ url: 'https://example.org/a', title: '材料', snippet: '1959' }]);
    }
    const ctx = makeCtx();
    runAgentLoop.mockResolvedValueOnce({ output: {
      action: 'update', path: 'wiki/general/quicksort.md', content: PAGE_MD.replace('sources: []', 'sources: [fake]'),
    } });
    const r = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(parseFrontmatter((r.output as { content: string }).content).data.sources).toEqual([]);
    expect(ctx.citedSources!.size).toBe(0);
  });

  it('无检索的结果事件不暗示核实了正文', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    runAgentLoop.mockResolvedValue({ output: { content: PAGE_MD } });
    const ctx = makeCtx();
    const run = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(run.output).toMatchObject({ action: 'update', path: 'wiki/general/quicksort.md' });
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.stringMatching(/self-check.*without external/i), expect.objectContaining({ outcome: 'self' }));
  });

  it('not configured → runs self-check skill (ingest-verifier)', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    runAgentLoop.mockResolvedValue({ runId: 'r', output: { action: 'update', path: 'p', content: 'self' }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 });
    const ctx = makeCtx();
    await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop).toHaveBeenCalledTimes(1);
    expect(runAgentLoop.mock.calls[0][0].skill.id).toBe('ingest-verifier');
  });

  it.each(['搜索前', '有证据', '无证据'])('另一页冲突后本页停止派发新请求（%s）', async stage => {
    isWebSearchConfigured.mockReturnValue(true);
    const ctx = makeCtx();
    const conflict = new Error('page changed');
    ctx.assertCanDispatch = () => {
      if ((stage === '搜索前' ? runAgentLoop : webSearch).mock.calls.length) throw conflict;
    };
    runAgentLoop.mockResolvedValueOnce({ output: { doubtfulClaims: [{ excerpt: 'a', query: 'q', reason: 'why' }] } });
    webSearch.mockResolvedValue([{ title: 'a', url: 'https://example.org', snippet: stage === '有证据' ? 'b' : '' }]);
    await expect(runPageVerification({ resolveSkill, ctx, input: baseInput() })).rejects.toBe(conflict);
    expect(runAgentLoop).toHaveBeenCalledOnce();
    expect(webSearch).toHaveBeenCalledTimes(stage === '搜索前' ? 0 : 1);
  });

  it('triage empty → passthrough, no search/apply', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop.mockResolvedValueOnce({ runId: 'r', output: { doubtfulClaims: [] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 });
    const ctx = makeCtx();
    const r = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop).toHaveBeenCalledTimes(1); // triage only
    expect(webSearch).not.toHaveBeenCalled();
    const out = r.output as { action: string; path: string; content: string };
    expect(out.action).toBe('update'); // slug in existingPages
    expect(out.content).toBe(PAGE_MD); // passthrough
  });

  it('has evidence → apply, cited urls appended to frontmatter + recorded in ctx', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockResolvedValueOnce({ runId: 'r1', output: { doubtfulClaims: [{ excerpt: 'invented in 1959', query: 'quicksort invented year', reason: 'date' }] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 })
      .mockResolvedValueOnce({ runId: 'r2', output: { action: 'update', path: 'wiki/general/quicksort.md', content: PAGE_MD.replace('1959', '1959 (Hoare)'), citedSources: [{ url: 'https://en.wikipedia.org/wiki/Quicksort', title: 'Quicksort - Wikipedia' }] }, tokensUsed: 2, stepCount: 1, cacheHitTokens: 0 });
    webSearch.mockResolvedValue([{ title: 'Quicksort - Wikipedia', url: 'https://en.wikipedia.org/wiki/Quicksort', snippet: 'developed by Tony Hoare in 1959' }]);
    const ctx = makeCtx();
    const r = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop).toHaveBeenCalledTimes(2); // triage + apply
    expect(webSearch).toHaveBeenCalledTimes(1);
    const out = r.output as { content: string };
    expect(out.content).toContain('https://en.wikipedia.org/wiki/Quicksort'); // in frontmatter sources
    expect(ctx.citedSources!.get('https://en.wikipedia.org/wiki/Quicksort')).toMatchObject({
      title: 'Quicksort - Wikipedia',
      citedBy: ['quicksort'],
      fallbackContent: 'developed by Tony Hoare in 1959',
    });
  });

  it('has evidence → persists ctx.citedSources to checkpoint (⑨ 续传补源)', async () => {
    searchProvider.mockReturnValue('deepseek');
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockResolvedValueOnce({ runId: 'r1', output: { doubtfulClaims: [{ excerpt: 'e', query: 'quicksort year', reason: 'date' }] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 })
      .mockResolvedValueOnce({ runId: 'r2', output: { action: 'update', path: 'wiki/general/quicksort.md', content: PAGE_MD, citedSources: [{ url: 'https://en.wikipedia.org/wiki/Quicksort', title: 'Quicksort - Wikipedia' }] }, tokensUsed: 2, stepCount: 1, cacheHitTokens: 0 });
    webSearch.mockResolvedValue([{ title: 'Quicksort - Wikipedia', url: 'https://en.wikipedia.org/wiki/Quicksort', snippet: 'Tony Hoare 1959' }]);
    const putCitedSources = vi.fn();
    const ctx = {
      emit: vi.fn(),
      citedSources: new Map<string, CitedSource>(),
      checkpoint: { putCitedSources, getCitedSources: () => [] },
    } as unknown as AgentContext;
    await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(putCitedSources).toHaveBeenCalledTimes(1);
    const persisted = putCitedSources.mock.calls[0][0] as CitedSource[];
    expect(persisted).toEqual([...ctx.citedSources!.values()]);
    expect(persisted[0]).toMatchObject({
      provider: 'deepseek', url: 'https://en.wikipedia.org/wiki/Quicksort', citedBy: ['quicksort'], fallbackContent: 'Tony Hoare 1959',
    });
  });

  it('triage empty → does NOT persist citedSources (no checkpoint write)', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop.mockResolvedValueOnce({ runId: 'r', output: { doubtfulClaims: [] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 });
    const putCitedSources = vi.fn();
    const ctx = {
      emit: vi.fn(),
      citedSources: new Map<string, CitedSource>(),
      checkpoint: { putCitedSources, getCitedSources: () => [] },
    } as unknown as AgentContext;
    await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(putCitedSources).not.toHaveBeenCalled();
  });

  it('只有网址、空摘录或空白摘要时走自检，不生成空来源', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    searchProvider.mockReturnValue('exa');
    const hits = searchResults('exa', { results: [{ url: 'https://example.org/a', highlights: [] }] }, 5);
    expect(hits).toHaveLength(1);
    webSearch.mockResolvedValue([...hits, { title: '标题', url: 'https://example.org/b', snippet: '   ' }]);
    runAgentLoop.mockResolvedValueOnce({ output: { doubtfulClaims: [{ excerpt: 'x', query: 'q', reason: 'r' }] } })
      .mockResolvedValueOnce({ output: { content: PAGE_MD, citedSources: hits } });
    const ctx = makeCtx();
    await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop.mock.calls[1][0].skill.id).toBe('ingest-verifier');
    expect(ctx.citedSources?.size).toBe(0);
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({
      outcome: 'self', matched: 0,
    }));
  });

  it('混合结果只把有摘要的网页交给核查并接受其引用', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    searchProvider.mockReturnValue('deepseek');
    const bare = { url: 'https://example.org/bare', title: '只有标题', snippet: '' };
    const cited = { url: 'https://example.org/cited', title: '档案', snippet: '档案摘录' };
    webSearch.mockResolvedValueOnce([bare]).mockResolvedValueOnce([bare, cited]);
    const claims = ['a', 'b'].map(query => ({ excerpt: 'x', reason: 'r', query }));
    runAgentLoop.mockResolvedValueOnce({ output: { doubtfulClaims: claims } })
      .mockResolvedValueOnce({ output: { content: PAGE_MD, citedSources: [bare, cited] } });
    const ctx = makeCtx();
    const result = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop.mock.calls[1][0].input.evidence).toEqual([
      { ...claims[0], results: [] }, { ...claims[1], results: [cited] },
    ]);
    expect([...ctx.citedSources!.keys()]).toEqual([cited.url]);
    expect(parseFrontmatter((result.output as { content: string }).content).data.sources).toEqual([cited.url]);
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({
      outcome: 'searched', matched: 1, cited: 1,
    }));
  });

  it('has doubtful but zero evidence → self-check', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockResolvedValueOnce({ runId: 'r1', output: { doubtfulClaims: [{ excerpt: 'x', query: 'q', reason: 'r' }] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 })
      .mockResolvedValueOnce({ runId: 'r2', output: { action: 'update', path: 'p', content: 'self' }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 });
    webSearch.mockResolvedValue([]); // zero results
    const ctx = makeCtx();
    await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(webSearch).toHaveBeenCalledTimes(1);
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
    expect(runAgentLoop.mock.calls[1][0].skill.id).toBe('ingest-verifier'); // fell back to self-check
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), {
      slug: 'quicksort', outcome: 'self', flagged: 1, searched: 1, matched: 0,
    });
  });

  it('dedups queries and caps at 3 searches', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const claims = [
      { excerpt: 'a', query: 'dup', reason: 'r' },
      { excerpt: 'b', query: 'dup', reason: 'r' },
      { excerpt: 'c', query: 'q2', reason: 'r' },
      { excerpt: 'd', query: 'q3', reason: 'r' },
      { excerpt: 'e', query: 'q4', reason: 'r' },
    ];
    runAgentLoop
      .mockResolvedValueOnce({ runId: 'r1', output: { doubtfulClaims: claims }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 })
      .mockResolvedValueOnce({ runId: 'r2', output: { action: 'update', path: 'p', content: PAGE_MD, citedSources: [] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 });
    webSearch.mockResolvedValue([{ title: 't', url: 'https://x.com', snippet: 's' }]);
    const ctx = makeCtx();
    await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    // unique queries: dup,q2,q3,q4 → capped to 3
    expect(webSearch).toHaveBeenCalledTimes(3);
  });

  // --- triage 自身抛错的降级链（自检 → passthrough）---------------------------

  /** 取本次 run emit 过的 ingest:warn 事件消息。 */
  function warnMessages(ctx: AgentContext): string[] {
    const emit = ctx.emit as unknown as { mock: { calls: unknown[][] } };
    return emit.mock.calls.filter((c) => c[0] === 'ingest:warn').map((c) => String(c[1]));
  }

  it('triage 抛错后降级自检，保留正文但不采用旧技能提供的页面身份', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockRejectedValueOnce(new Error('No object generated: the model did not return a response.'))
      .mockResolvedValueOnce({ runId: 'r2', output: { action: 'create', path: 'p', content: 'self' }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 });
    const ctx = makeCtx();
    const r = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop).toHaveBeenCalledTimes(2); // triage(挂) + 自检
    expect(runAgentLoop.mock.calls[1][0].skill.id).toBe('ingest-verifier');
    expect(webSearch).not.toHaveBeenCalled(); // 没有 claims 可搜
    expect(r.output).toMatchObject({ action: 'update', path: 'wiki/general/quicksort.md' });
    const checked = parseFrontmatter((r.output as { content: string }).content);
    expect(checked.data.title).toEqual('Quicksort');
    expect(checked.body.trim()).toEqual('self');
    expect(warnMessages(ctx)).toHaveLength(1); // 「这页没走 triage」必须可见
  });

  it('triage 与自检都抛错 → 原样通过，内容逐字未变', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop.mockRejectedValue(new Error('boom'));
    const ctx = makeCtx();
    const r = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop).toHaveBeenCalledTimes(2); // 不再有第三次尝试
    const out = r.output as { action: string; path: string; content: string };
    expect(out.content).toBe(PAGE_MD); // 降级不得改写正文
    expect(out.action).toBe('update'); // slug 命中 existingPages
    expect(out.path).toBe('wiki/general/quicksort.md');
    expect(warnMessages(ctx)).toHaveLength(2); // triage 失败 + 自检失败各一条
  });

  it.each([true, false])('收到同批停派错误时不降级为旧稿或继续自检（联网 %s）', async online => {
    isWebSearchConfigured.mockReturnValue(online);
    const ctx = makeCtx();
    const failure = new Error('checkpoint busy');
    runAgentLoop.mockImplementationOnce(async () => {
      ctx.assertCanDispatch = () => { throw failure; };
      throw failure;
    });
    await expect(runPageVerification({ resolveSkill, ctx, input: baseInput() })).rejects.toBe(failure);
    expect(runAgentLoop).toHaveBeenCalledOnce();
    expect(warnMessages(ctx)).toHaveLength(0);
  });

  it('triage 抛 AgentCancelled → 原样上抛（取消不是失败，不降级）', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop.mockRejectedValueOnce(new AgentCancelled());
    const ctx = makeCtx();
    await expect(runPageVerification({ resolveSkill, ctx, input: baseInput() })).rejects.toBeInstanceOf(AgentCancelled);
    expect(runAgentLoop).toHaveBeenCalledTimes(1); // 不跑自检
    expect(warnMessages(ctx)).toHaveLength(0);
  });

  it('自检阶段抛 AgentCancelled → 原样上抛（不兜成 passthrough）', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockRejectedValueOnce(new Error('triage boom'))
      .mockRejectedValueOnce(new AgentCancelled());
    const ctx = makeCtx();
    await expect(runPageVerification({ resolveSkill, ctx, input: baseInput() })).rejects.toBeInstanceOf(AgentCancelled);
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
  });

  it('apply 抛错 → 原样上抛（降级只包 triage/自检，不得包住 apply）', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockResolvedValueOnce({ runId: 'r1', output: { doubtfulClaims: [{ excerpt: 'e', query: 'q', reason: 'r' }] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 })
      .mockRejectedValueOnce(new Error('apply boom'));
    webSearch.mockResolvedValue([{ title: 't', url: 'https://x.com', snippet: 's' }]);
    const ctx = makeCtx();
    // apply 已经拿到证据，是真正的核查产出环节；静默 passthrough 会丢掉已付费的核查结果。
    await expect(runPageVerification({ resolveSkill, ctx, input: baseInput() })).rejects.toThrow('apply boom');
  });

  it('triage 抛 BudgetExceededError → 原样上抛（预算击穿是控制流，不降级）', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop.mockRejectedValueOnce(new BudgetExceededError('maxTokensPerJob', 10, 5));
    const ctx = makeCtx();
    await expect(runPageVerification({ resolveSkill, ctx, input: baseInput() })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(runAgentLoop).toHaveBeenCalledTimes(1);
  });

  it('自检抛 BudgetExceededError → 原样上抛（不兜成 passthrough）', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockRejectedValueOnce(new Error('triage boom'))
      .mockRejectedValueOnce(new BudgetExceededError('maxTokensPerJob', 10, 5));
    const ctx = makeCtx();
    await expect(runPageVerification({ resolveSkill, ctx, input: baseInput() })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
  });

  it('零证据 → 自检抛错 → 原样通过（三处「转自检」统一收口）', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop
      .mockResolvedValueOnce({ runId: 'r1', output: { doubtfulClaims: [{ excerpt: 'x', query: 'q', reason: 'r' }] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 })
      .mockRejectedValueOnce(new Error('self-check boom'));
    webSearch.mockResolvedValue([]); // 零证据 → 转自检
    const ctx = makeCtx();
    const r = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
    expect((r.output as { content: string }).content).toBe(PAGE_MD);
    expect(warnMessages(ctx)).toHaveLength(1);
  });

  it('未配置 web 搜索 → 自检抛错 → 原样通过（同一处收口）', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    runAgentLoop.mockRejectedValueOnce(new Error('self-check boom'));
    const ctx = makeCtx();
    const r = await runPageVerification({ resolveSkill, ctx, input: baseInput() });
    expect(runAgentLoop).toHaveBeenCalledTimes(1);
    expect((r.output as { content: string }).content).toBe(PAGE_MD);
    expect(warnMessages(ctx)).toHaveLength(1);
  });

  it('content 缺失时不 passthrough，抛原异常（宁可失败也不提交空页覆盖上一阶段产物）', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    runAgentLoop.mockRejectedValueOnce(new Error('self-check boom'));
    const ctx = makeCtx();
    await expect(
      runPageVerification({ resolveSkill, ctx, input: baseInput({ content: undefined }) }),
    ).rejects.toThrow('self-check boom');
  });

  describe('搜索预算随难点档位缩放（P1 T5）', () => {
    const manyClaims = Array.from({ length: 8 }, (_, i) => ({
      excerpt: `claim ${i}`,
      query: `query ${i}`,
      reason: 'check',
    }));

    function runWithDifficulties(difficulties: unknown) {
      isWebSearchConfigured.mockReturnValue(true);
      runAgentLoop
        .mockResolvedValueOnce({ runId: 't', output: { doubtfulClaims: manyClaims }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 })
        .mockResolvedValueOnce({ runId: 'a', output: { action: 'update', path: 'p', content: PAGE_MD, citedSources: [] }, tokensUsed: 1, stepCount: 1, cacheHitTokens: 0 });
      webSearch.mockResolvedValue([{ url: 'https://e.com', title: 't', snippet: 's' }]);
      return runPageVerification({ resolveSkill, ctx: makeCtx(), input: baseInput({ difficulties }) });
    }

    it('无难点/无 high → normal 档：搜索上限 3', async () => {
      await runWithDifficulties([{ concept: 'x', difficulty: 'medium' }]);
      expect(webSearch).toHaveBeenCalledTimes(3);
    });

    it('含 high 难点 → deep 档：搜索上限 6', async () => {
      await runWithDifficulties([
        { concept: 'x', difficulty: 'high' },
        { concept: 'y', difficulty: 'low' },
      ]);
      expect(webSearch).toHaveBeenCalledTimes(6);
    });

    it('difficulties 缺失时维持 normal 档', async () => {
      await runWithDifficulties(undefined);
      expect(webSearch).toHaveBeenCalledTimes(3);
    });
  });
});

describe('只返回修改内容的自检', () => {
  const article = PAGE_MD + '\n算例 6 × 3 = 16。\n\n图示 18。\n';
  function check(edits: unknown, content = article) {
    isWebSearchConfigured.mockReturnValue(false);
    const ctx = makeCtx();
    runAgentLoop.mockResolvedValueOnce({
      runId: 'v5', output: { edits }, tokensUsed: 32, stepCount: 1, cacheHitTokens: 7,
    });
    return runPageVerification({ resolveSkill, ctx, input: baseInput({ content }) })
      .then(result => ({ result, ctx }));
  }

  it('后一项仅匹配原文，不重复处理前一项刚插入的同名片段', async () => {
    const { result } = await check([
      { before: '甲', after: '乙' },
      { before: '乙', after: '丙' },
    ], PAGE_MD + '甲 乙');
    expect(result.output).toMatchObject({ content: PAGE_MD + '乙 丙' });
  });

  it('按页面身份写入，替换文本里的美元符号及其他段落原样保留', async () => {
    const { result, ctx } = await check([
      { before: '图示 18', after: '图示 $&' },
      { before: '6 × 3 = 16', after: '6 × 3 = 18' },
    ]);
    expect(result.output).toEqual({
      action: 'update', path: 'wiki/general/quicksort.md',
      content: PAGE_MD + '\n算例 6 × 3 = 18。\n\n图示 $&。\n',
    });
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({ outcome: 'self' }));
    expect(runAgentLoop).toHaveBeenCalledTimes(1);
  });

  it('无改动的空列表保留字节，标为已自检', async () => {
    const { result, ctx } = await check([]);
    expect(result.output).toMatchObject({ content: article });
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({ outcome: 'self' }));
  });

  it.each([
    ['找不到', [{ before: '算例', after: 'X' }, { before: 'missing', after: 'Y' }]],
    ['重叠', [{ before: '算例 6', after: 'X' }, { before: '6 × 3', after: 'Y' }]],
    ['页头', [{ before: 'title: Quicksort', after: 'title: X' }]],
    ['新增外链', [{ before: '算例', after: '[X](https://example.org)' }]],
    ['空定位', [{ before: '', after: 'X' }]],
    ['缺值', [{ before: '算例' }]],
    ['多处匹配', [{ before: 'aa', after: 'X' }]],
  ])('%s 时拒绝整组，保留原稿与用量', async (_, edits) => {
    const content = article + 'aaa';
    const { result, ctx } = await check(edits, content);
    expect(result).toMatchObject({ output: { content }, tokensUsed: 32, cacheHitTokens: 7 });
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({ outcome: 'unverified' }));
    expect(runAgentLoop).toHaveBeenCalledTimes(1);
  });
});
