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
import { uniqueExcerptStart } from '../verification-excerpts';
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
  it.each([true, false])('主题简报不参与原话保护，外查有结果 %s 时均以实际证据核查', async matched => {
    const before = '成功率为20%。', after = '成功率为25%。';
    const draft = PAGE_MD + '\n共20次，成功5次。' + before;
    const input = baseInput({ content: draft, relevantChunks: [{ text: before }], isPromptSource: false });
    const ctx = Object.assign(makeCtx(), { isPromptSource: true });
    const hit = { url: 'https://example.org/result', title: '统计', snippet: after };
    isWebSearchConfigured.mockReturnValue(true);
    webSearch.mockResolvedValue(matched ? [hit] : []);
    runAgentLoop.mockResolvedValueOnce({ output: {
      edits: [], doubtfulClaims: [{ excerpt: before, query: '统计', reason: '核对比例' }],
    } }).mockResolvedValueOnce({ output: { edits: [matched
      ? { before, after, citations: [{ url: hit.url, quote: after }] }
      : { kind: 'calculation', before, after, quote: '共20次，成功5次' }],
    } });
    const result = await runPageVerification({ resolveSkill, ctx, input });
    expect(result.output).toMatchObject({ content: expect.stringContaining(after) });
    expect(ctx.citedSources?.has(hit.url)).toBe(matched);
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
    for (const [call] of runAgentLoop.mock.calls) expect(call.input.relevantChunks).toEqual([]);
    expect(input.relevantChunks).toEqual([{ text: before }]);
  });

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

  it.each([
    ['丢失原题', '\n> [!quiz] 测试\n> 题干\n>\n> ---\n>\n> ![答案][fig]\n\n[fig]: /api/assets/s/a.webp\n', ''],
    ['补图处于代码围栏内', '\n\n## 旧节\n\n示例图。\n\n![示例](/api/assets/s/a.webp)\n', '\n\n~~~text\n示例未结束'],
  ])('旧核查稿%s时保留底稿，不把弃用的网页记入来源和断点', async (_, baseline, revised) => {
    const draft = PAGE_MD + baseline;
    const hit = { title: '资料', url: 'https://example.org/report', snippet: '说明' };
    const putCitedSources = vi.fn();
    const ctx = Object.assign(makeCtx(), { checkpoint: { putCitedSources } });
    isWebSearchConfigured.mockReturnValue(true);
    webSearch.mockResolvedValue([hit]);
    runAgentLoop.mockResolvedValueOnce({ output: { doubtfulClaims: [{ excerpt: '1959', query: 'year', reason: 'date' }] } })
      .mockResolvedValueOnce({ output: { content: PAGE_MD + revised, citedSources: [hit] } });
    const r = await runPageVerification({ resolveSkill, ctx, input: baseInput({ content: draft }) });
    expect(r.output).toMatchObject({ content: draft });
    expect(ctx.citedSources?.size).toBe(0);
    expect(putCitedSources).not.toHaveBeenCalled();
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

describe('核查依据与正文逐条对应', () => {
  const broad = '感染了几乎整个欧亚大陆的人口。';
  const narrow = '感染了欧亚大陆的大量人口。';
  const population = '约1亿人中死亡2500万至3000万人，占三分之一到三分之二。';
  const note = '（按上述人数复算约为25%至30%，与原比例冲突，实际比例待考。）';
  const table = '| 句法分析 | 沿用完整学习率设置 |';
  const tuned = '| 句法分析 | 在开发集另选学习率，未报告最终值 |';
  const qualified = 'learning rates and beam size on the Section 22 development set';
  const caption = '14世纪的典型装束';
  const control = '摘要和表 2 为 41.8，正文为 41.0。';
  const pic = '![14世纪的典型装束](/api/assets/general/hat.webp)';
  const content = [PAGE_MD, broad, population, table, control, pic].join('\n\n');
  const input = baseInput({ content, relevantChunks: [
    { id: '1', text: '报道给出' + population },
    { id: '2', text: '疫情期间，' + narrow },
    { id: '3', text: 'We selected ' + qualified + ', all other parameters remained unchanged.' },
  ] });
  const edits = [
    { kind: 'source', before: table, after: tuned, quote: qualified },
    { kind: 'conflict', before: population, after: population + note, quote: population },
    { kind: 'source', before: broad, after: narrow, quote: narrow },
  ];
  const local = content.replace(table, tuned).replace(population, population + note).replace(broad, narrow);
  const claim = { excerpt: caption, query: 'plague doctor mask history', reason: '核实图注年代' };
  const hit = { title: '医学史研究', url: 'https://example.org/mask', snippet: 'First documented in the mid-seventeenth century in Italy.' };
  const change = { before: caption, after: '17世纪中叶才有文献记载的装束',
    citations: [{ url: hit.url, quote: 'mid-seventeenth century' }] };
  const run = (ctx = makeCtx()) => runPageVerification({ resolveSkill, ctx, input });

  it.each([true, false])('带编号、转义和嵌套方括号的图注仍保护后续原话，联网 %s', async online => {
    const statement = '总共20次，成功5次，成功率20%。';
    for (const [label, percent = '20%'] of [
      ['图表 [1]'], ['图表 \\[1\\]'], ['图表 [附件[1]]'], ['图表 \\]'],
      ['图表 [1]', '**20%**'], ['图表 \\[1\\]', '~~20%~~'], ['图表', '[20%](https://example.org/a)'],
      ['图表', '20\\%'], ['图表', '20&#37;'],
    ]) {
      for (const target of ['(/api/assets/s/x.webp)', '[ref]\n\n[ref]: /api/assets/s/x.webp']) {
        const draft = content + '\n\n![' + label + ' ' + statement.replace('20%', percent) + ']' + target;
        const before = percent.startsWith('20') ? percent : '20%', after = before.replace('20', '25');
        isWebSearchConfigured.mockReturnValue(online);
        if (online) {
          webSearch.mockResolvedValue([{ ...hit, snippet: statement }]);
          runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: before }] } })
            .mockResolvedValueOnce({ output: { edits: [{ before, after, citations: [{ url: hit.url, quote: statement }] }] } });
        } else {
          runAgentLoop.mockResolvedValueOnce({ output: { edits: [
            { kind: 'calculation', before, after, quote: '总共20次，成功5次' },
          ] } });
        }
        const ctx = makeCtx();
        const result = await runPageVerification({ resolveSkill, ctx,
          input: { ...input, content: draft, relevantChunks: online ? [] : [{ text: statement }] } });
        expect(result.output, label + percent + target).toMatchObject({ content: draft });
        expect(ctx.citedSources?.size).toBe(0);
      }
    }
  });

  it('原话带强调与转义标记时，仅允许更正同一图注的其他信息', async () => {
    const draft = content + '\n\n![**图表** \\[1\\] 旧标题。总共20次，成功5次，成功率**20%**。](/api/assets/s/x.webp)';
    isWebSearchConfigured.mockReturnValue(false);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [
      { kind: 'source', before: '旧标题', after: '新标题', quote: '新标题' },
    ] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(),
      input: { ...input, content: draft, relevantChunks: [{ text: '新标题。总共20次，成功5次，成功率20%。' }] } });
    expect(result.output).toMatchObject({ content: draft.replace('旧标题', '新标题') });
  });

  it.each(['125%', '1.25%', '1,125%', '-25%', '−25%', '.25%', '-.25%', '－25%', '− 25%', '−　25%',
    '1．25%', '－．25%', '1 125%'])('不能截短网页或本地材料中的数值 %s 作为 25%% 的证据', async value => {
    const before = '20%', after = '25%';
    const draft = content + '\n\n样本变化幅度为20%。';
    const snippet = '样本变化幅度为' + value + '。';
    for (const online of [true, false]) {
      isWebSearchConfigured.mockReturnValue(online);
      if (online) {
        webSearch.mockResolvedValue([{ ...hit, snippet }]);
        runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: before }] } })
          .mockResolvedValueOnce({ output: { edits: [{ before, after, citations: [{ url: hit.url, quote: after }] }] } });
      } else {
        runAgentLoop.mockResolvedValueOnce({ output: { edits: [{ kind: 'source', before, after, quote: after }] } });
      }
      const ctx = makeCtx();
      const result = await runPageVerification({ resolveSkill, ctx,
        input: { ...input, content: draft, relevantChunks: online ? [] : [{ text: snippet }] } });
      expect(result.output).toMatchObject({ content: draft });
      expect(ctx.citedSources?.size).toBe(0);
    }
  });

  it.each(['15/20', '1.5/20', '-5/20', '.5/20', '− 5/20'])('复算不能用 %s 中的局部数字代替 5/20', async value => {
    const draft = content + '\n\n' + value + '=20%。';
    isWebSearchConfigured.mockReturnValue(false);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [
      { kind: 'calculation', before: '20%', after: '25%', quote: '5/20' },
    ] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(), input: { ...input, content: draft } });
    expect(result.output).toMatchObject({ content: draft });
  });

  it.each(['~', '\\small ', '\\large ', '\\medspace ', '\\thickspace ', '\\hskip 1em '])(
    '不能从负值摘取正值作证或登记网页，排版为 %s', async layout => {
      const before = '20%', quote = '25\\%';
      const draft = content + '\n\n本期增长20%。';
      const snippet = '本期增幅为$-' + layout + quote + '$。';
      const edit = { kind: 'source', before, after: '25%', quote };
      for (const mode of ['self', 'triage', 'web']) {
        isWebSearchConfigured.mockReturnValue(mode !== 'self');
        webSearch.mockResolvedValue([{ ...hit, snippet }]);
        if (mode === 'web') {
          runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: before }] } })
            .mockResolvedValueOnce({ output: { edits: [{ ...edit, citations: [{ url: hit.url, quote }] }] } });
        } else runAgentLoop.mockResolvedValueOnce({ output: { edits: [edit], doubtfulClaims: [] } });
        const ctx = makeCtx(), put = vi.fn();
        ctx.checkpoint = { putCitedSources: put } as unknown as AgentContext['checkpoint'];
        const result = await runPageVerification({ resolveSkill, ctx, input: {
          ...input, content: draft, relevantChunks: mode === 'web' ? [] : [{ text: snippet }],
        } });
        expect(result.output).toMatchObject({ content: draft });
        expect(ctx.citedSources?.size).toBe(0);
        expect(put).not.toHaveBeenCalled();
        if (mode === 'web') expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String),
          expect.objectContaining({ outcome: 'unverified', searched: 1, matched: 1, cited: 0 }));
      }
    });

  it('完整数值在相似数字之后仍可用作本地证据', async () => {
    const draft = content + '\n\n试点组占20%。';
    isWebSearchConfigured.mockReturnValue(false);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [
      { kind: 'source', before: '20%', after: '25%', quote: '25%' },
    ] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(),
      input: { ...input, content: draft, relevantChunks: [{ text: '另一项为125%，旁注为.25%、− 25%，本项为25%。' }] } });
    expect(result.output).toMatchObject({ content: draft.replace('20%', '25%') });
  });

  it.each(['7\u202f125%', '7\u00a0125%', '7 125%'])('千分位不能拆成两个数 %s', value => {
    expect(uniqueExcerptStart(value, '125%')).toBe(-1);
    expect(uniqueExcerptStart(value, '7')).toBe(-1);
    expect(uniqueExcerptStart(value, value)).toBe(0);
  });

  it.each([
    ['合计20，5/20为四分之一。', '5/20'], ['- 25% 属于试点组。', '25%'], ['试点组为− 25%。', '− 25%'],
    ['总计为.25%。', '.25%'], ['对照组为－.25%。', '－.25%'], ['两组分别为20，25。', '25'],
  ])('保留中文标点、列表或正负号处的完整值 %s', (text, value) => {
    expect(uniqueExcerptStart(text, value)).toBe(text.indexOf(value));
  });

  it.each([
    '120%', '1.20%', '-20%', '.20%', '-.20%', '－20%', '− 20%', '−**20%**', '&minus;20%',
  ])('不能只选中 %s 内的 20%% 来修订或发起检索', async value => {
    const draft = content + '\n\n原数字为' + value + '。';
    const quote = '正确值为25%。';
    const edit = { kind: 'source', before: '20%', after: '25%', quote };
    webSearch.mockResolvedValue([hit]);
    for (const online of [false, true]) {
      isWebSearchConfigured.mockReturnValue(online);
      runAgentLoop.mockResolvedValueOnce({ output: online
        ? { edits: [], doubtfulClaims: [{ ...claim, excerpt: edit.before }] } : { edits: [edit] } });
      const result = await runPageVerification({ resolveSkill, ctx: makeCtx(),
        input: { ...input, content: draft, relevantChunks: [{ text: quote }] } });
      expect(result.output).toMatchObject({ content: draft });
      expect(webSearch).not.toHaveBeenCalled();
    }
  });

  it.each(['改原话', '在引语外补充'] as const)('网页摘录也是逐字原文，核查修订 %s', async choice => {
    const statement = '总共20次，成功5次，成功率20%。';
    const quoted = '原文说：“' + statement + '”';
    const draft = content + '\n\n' + quoted;
    const append = choice === '在引语外补充';
    const before = append ? quoted : '20%';
    const after = append ? quoted + '（据前两项复算应为25%，与原文不符。）' : '25%';
    isWebSearchConfigured.mockReturnValue(true);
    webSearch.mockResolvedValue([{ ...hit, snippet: statement }]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: before }] } })
      .mockResolvedValueOnce({ output: { edits: [{ before, after, citations: [{ url: hit.url, quote: statement }] }] } });
    const ctx = makeCtx();
    const result = await runPageVerification({ resolveSkill, ctx, input: { ...input, content: draft, relevantChunks: [] } });
    expect((result.output as { content: string }).content).toContain(append ? after : quoted);
    expect(ctx.citedSources?.has(hit.url)).toBe(append);
  });

  it.each(['替换原话', '隐藏原话', '在原话外说明'])('网页提供另一版本时，%s 同步核对实际引用', async choice => {
    const original = '“总共20次，成功5次，成功率20%。”';
    const draft = content + '\n\n原报告写道：' + original;
    const snippet = '更正通知：复查后，成功率为25%。';
    const keep = choice === '在原话外说明';
    const before = choice === '替换原话' ? '20%' : original;
    const after = keep ? original + '（' + snippet + '）' : choice === '隐藏原话' ? '<!--' + original + '-->' : '25%';
    isWebSearchConfigured.mockReturnValue(true);
    webSearch.mockResolvedValue([{ ...hit, snippet }]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: before }] } })
      .mockResolvedValueOnce({ output: { edits: [{ before, after, citations: [{ url: hit.url, quote: snippet }] }] } });
    const ctx = makeCtx();
    const result = await runPageVerification({ resolveSkill, ctx, input: { ...input, content: draft, relevantChunks: [] } });
    if (keep) expect((result.output as { content: string }).content).toContain('原报告写道：' + after);
    else expect(result.output).toMatchObject({ content: draft });
    expect(ctx.citedSources?.has(hit.url)).toBe(keep);
  });

  it.each([
    ['原报告写道：**“已经全部通过”**', '已经全部通过', '仅部分通过', '更正：仅部分通过。'],
    ['The report says: ‘The participants’ success rate was 20%.’', '20%', '25%', 'The actual success rate was 25%.'],
  ])('即使新网页有更正也不能直接改写 %s 或登记被拒的出处', async (original, before, after, snippet) => {
    const draft = content + '\n\n' + original;
    isWebSearchConfigured.mockReturnValue(true);
    webSearch.mockResolvedValue([{ ...hit, snippet }]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: before }] } })
      .mockResolvedValueOnce({ output: { edits: [{ before, after, citations: [{ url: hit.url, quote: snippet }] }] } });
    const ctx = makeCtx();
    const result = await runPageVerification({ resolveSkill, ctx, input: { ...input, content: draft, relevantChunks: [] } });
    expect(result.output).toMatchObject({ content: draft });
    expect(ctx.citedSources?.has(hit.url)).toBe(false);
  });

  it.each([
    ['增长率为−\n25%。', '20%', '25%', '25%'],
    ['增长率为−\r\n[[收益率|25%]]。', '20%', '25%', '25%'],
    ['该论文发表于2025年。[下载原文](/archive/2024/report.pdf)', '2023', '2024', '2024'],
    ['该论文发表于2025年。<!-- 旧稿发表于2024年 -->', '2023', '2024', '2024'],
    ['论文发表于 $2025 % 旧稿 2024$ 年。', '2023', '2024', '2024'],
    ['论文发表于 \\(2025 % **旧稿** 2024\\) 年。', '2023', '2024', '2024'],
    ['\\[\n- 25\\%\n\\]', '20%', '25%', '25\\%'],
    ['~~~text 旧稿发表于2024年\n现稿发表于2025年\n~~~', '2023', '2024', '2024'],
    ['总共20次，成功5次，成功率为 20%。', '20%', '25%', '总共20次，成功5次'],
  ])('网页摘录不可见、截断数值或改写原话时，不登记 %s', async (snippet, before, after, quote) => {
    const draft = content + '\n\n' + (before === '2023' ? '该论文发表于2023年。' : '总共20次，成功5次，成功率为\n20%。');
    isWebSearchConfigured.mockReturnValue(true);
    webSearch.mockResolvedValue([{ ...hit, snippet }]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: before }] } })
      .mockResolvedValueOnce({ output: { edits: [{ before, after, citations: [{ url: hit.url, quote }] }] } });
    const ctx = makeCtx();
    const put = vi.fn();
    ctx.checkpoint = { putCitedSources: put } as unknown as AgentContext['checkpoint'];
    const result = await runPageVerification({ resolveSkill, ctx, input: { ...input, content: draft, relevantChunks: [] } });
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
    expect(result.output).toMatchObject({ content: draft });
    expect(ctx.citedSources?.has(hit.url)).toBe(false);
    expect(put).not.toHaveBeenCalled();
  });

  it.each([true, false])('网页原文含 Wiki 链接，复算写在原文外 %s 决定是否持久化引用', async append => {
    const original = '本次[[other:pilot#统计|**试点**]]共20次，成功5次，成功率20%。';
    const draft = content + '\n\n' + original;
    const before = append ? original : '20%';
    const after = append ? original + '按上述数量复算为25%。' : '25%';
    const snippet = '本次试点共20次，成功5次，成功率20%。';
    isWebSearchConfigured.mockReturnValue(true);
    webSearch.mockResolvedValue([{ ...hit, snippet }]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: before }] } })
      .mockResolvedValueOnce({ output: { edits: [{ before, after, citations: [{ url: hit.url, quote: snippet }] }] } });
    const ctx = makeCtx();
    const put = vi.fn();
    ctx.checkpoint = { putCitedSources: put } as unknown as AgentContext['checkpoint'];
    const result = await runPageVerification({ resolveSkill, ctx, input: { ...input, content: draft, relevantChunks: [] } });
    if (append) expect((result.output as { content: string }).content).toContain(after);
    else expect(result.output).toMatchObject({ content: draft });
    expect(ctx.citedSources?.has(hit.url)).toBe(append);
    expect(put).toHaveBeenCalledTimes(append ? 1 : 0);
  });

  it.each([true, false])('修正表格中一个单元格，额外插入表格列 %s 时按正文处理出处', async overflow => {
    const draft = content + '\n\n| 组别 | 结果 |\n|---|---|\n| 试点甲组 | “成功率20%。” |';
    const before = '试点甲组';
    const after = overflow ? '试点甲组 | 正式样本' : '正式样本甲组';
    const snippet = '甲组最终计入正式样本。';
    isWebSearchConfigured.mockReturnValue(true);
    webSearch.mockResolvedValue([{ ...hit, snippet }]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: before }] } })
      .mockResolvedValueOnce({ output: { edits: [{ before, after, citations: [{ url: hit.url, quote: snippet }] }] } });
    const ctx = makeCtx();
    const result = await runPageVerification({ resolveSkill, ctx, input: { ...input, content: draft, relevantChunks: [] } });
    if (overflow) expect(result.output).toMatchObject({ content: draft });
    else expect((result.output as { content: string }).content).toContain('| 正式样本甲组 | “成功率20%。” |');
    expect(ctx.citedSources?.has(hit.url)).toBe(!overflow);
  });

  it.each([true, false])('网页核查写入后图片是否可见 %s 决定是否采纳出处', async visible => {
    const image = '![x](/api/assets/s/a.webp)';
    const before = '函数值为 ' + image + '。';
    const after = '函数值为 ' + (visible ? image + ' 的平方 \\(x^2\\)' : '\\(' + image + '^2\\)') + '。';
    const draft = content + '\n\n' + before;
    const snippet = '更正为 x 的平方。';
    isWebSearchConfigured.mockReturnValue(true);
    webSearch.mockResolvedValue([{ ...hit, snippet }]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: before }] } })
      .mockResolvedValueOnce({ output: { edits: [{ before, after, citations: [{ url: hit.url, quote: snippet }] }] } });
    const ctx = makeCtx();
    const result = await runPageVerification({ resolveSkill, ctx, input: { ...input, content: draft, relevantChunks: [] } });
    if (visible) expect((result.output as { content: string }).content).toContain(after);
    else expect(result.output).toMatchObject({ content: draft });
    expect(ctx.citedSources?.has(hit.url)).toBe(visible);
  });

  it.each([['$25%$', false], ['\\(25%\\)', false], ['$25\\%$', true]] as const)(
    '核对网页修订 %s 中实际显示的百分比和出处', async (after, accepted) => {
      const draft = content + '\n\n本次成功率为20%。';
      const before = '20%', snippet = '本次成功率为25%。';
      isWebSearchConfigured.mockReturnValue(true);
      webSearch.mockResolvedValue([{ ...hit, snippet }]);
      runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: before }] } })
        .mockResolvedValueOnce({ output: { edits: [{ before, after, citations: [{ url: hit.url, quote: snippet }] }] } });
      const ctx = makeCtx();
      const result = await runPageVerification({ resolveSkill, ctx, input: { ...input, content: draft, relevantChunks: [] } });
      if (accepted) expect((result.output as { content: string }).content).toContain('本次成功率为' + after + '。');
      else expect(result.output).toMatchObject({ content: draft });
      expect(ctx.citedSources?.has(hit.url)).toBe(accepted);
    });

  it('另一条断言的网页摘录不能阻止本条有证据的更正', async () => {
    const right = '实验成功率为25%。';
    const wrong = '实验成功率为20%。';
    const draft = content + '\n\n' + wrong;
    const second = { ...claim, excerpt: wrong, query: '实验' };
    const other = { ...hit, url: hit.url + '/test', snippet: right };
    isWebSearchConfigured.mockReturnValue(true);
    webSearch.mockImplementation(async query => query === second.query ? [other] : [{ ...hit, snippet: hit.snippet + '\n' + wrong }]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [claim, second] } })
      .mockResolvedValueOnce({ output: { edits: [change,
        { before: wrong, after: right, citations: [{ url: other.url, quote: right }] },
      ] } });
    const ctx = makeCtx();
    const result = await runPageVerification({ resolveSkill, ctx, input: { ...input, content: draft, relevantChunks: [] } });
    expect((result.output as { content: string }).content).toContain(right);
    expect(ctx.citedSources?.size).toBe(2);
  });

  it('允许按对应网页证据修正含带引号称谓的图注，不把引号内的术语误认成来源原话', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const before = '中世纪欧洲"鸟嘴医生"（瘟疫医生）的典型装束';
    const draft = content.replace(caption, before);
    webSearch.mockResolvedValue([hit]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: before }] } })
      .mockResolvedValueOnce({ output: { edits: [{ ...change, before }] } });
    const ctx = makeCtx();
    const result = await runPageVerification({ resolveSkill, ctx, input: { ...input, content: draft, relevantChunks: [] } });
    expect((result.output as { content: string }).content).toContain(pic.replace(caption, change.after));
    expect(ctx.citedSources?.has(hit.url)).toBe(true);
  });

  it.each([
    ['mermaid', 'A --> B["极小多项式 p(z)"]', true],
    ['mermaid', 'A --> C["极小多项式 p(z)"]', false],
    ['mermaid', 'A --> B["极小多项式 q(z)"]', false],
    ['text', 'A --> B["极小多项式 p(z)"]', false],
  ] as const)('只允许在选中的 Mermaid 摘录内补标签引号、删行尾空白 %s %s', async (lang, adjusted, allowed) => {
    isWebSearchConfigured.mockReturnValue(true);
    const prefix = '\n\n~~~' + lang + '\nflowchart LR\n';
    const before = caption + '。' + prefix + 'A --> B[极小多项式 p(z)] \t\n~~~';
    const after = change.after + '。' + prefix + adjusted + '\n~~~';
    const draft = content + '\n\n' + before;
    webSearch.mockResolvedValue([hit]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: before }] } })
      .mockResolvedValueOnce({ output: { edits: [{ ...change, before, after }] } });
    const ctx = makeCtx();
    const result = await runPageVerification({ resolveSkill, ctx, input: { ...input, content: draft } });
    expect((result.output as { content: string }).content).toContain(allowed ? after : before);
    expect(ctx.citedSources?.size).toBe(allowed ? 1 : 0);
  });

  it.each([false, true])('核对转述范围、实验条件与来源矛盾不需额外调用，已配置联网 %s', async online => {
    isWebSearchConfigured.mockReturnValue(online);
    runAgentLoop.mockResolvedValueOnce({ output: { edits, doubtfulClaims: [] }, tokensUsed: 42 });
    const ctx = makeCtx();
    const result = await run(ctx);
    expect(result).toMatchObject({ output: { action: 'update', content: local }, tokensUsed: 42 });
    expect(runAgentLoop).toHaveBeenCalledOnce();
    expect(webSearch).not.toHaveBeenCalled();
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), { slug: 'quicksort', outcome: 'self' });
    expect(ctx.citedSources?.size).toBe(0);
  });

  it.each([false, true])('不接受伪造原文、直接篡改来源原话、重叠与无据外链，已配置联网 %s', async online => {
    isWebSearchConfigured.mockReturnValue(online);
    for (const invalid of [
      [{ ...edits[0], quote: 'a final rate of 0.12' }],
      [{ ...edits[1], after: '仅占25%至30%。' }],
      [{ ...edits[1], kind: 'source', after: '原文错了。' }],
      [{ ...edits[1], kind: 'calculation', after: '只有四分之一。' }],
      [{ ...edits[0], before: 'title: Quicksort' }],
      [{ ...edits[0], after: '[断言](https://example.org/fake)' }],
      [{ ...edits[0], after: '' }],
      [{ ...edits[0], before: '稿件里没有这一句' }],
      [edits[0], edits[0]],
    ]) {
      const ctx = makeCtx();
      runAgentLoop.mockResolvedValueOnce({ output: { edits: invalid, doubtfulClaims: [] } });
      expect((await run(ctx)).output).toMatchObject({ content });
      expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({ outcome: 'unverified' }));
    }
    expect(webSearch).not.toHaveBeenCalled();
  });

  it('续传或再次采集时，已在原句后面的同一条复算说明只保留一次', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop.mockResolvedValueOnce({ output: { edits, doubtfulClaims: [] } });
    const draft = content.replace(population, population + note);
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(), input: { ...input, content: draft } });
    expect(result.output).toMatchObject({ content: local });
    expect(webSearch).not.toHaveBeenCalled();
  });

  it('位置包含原文引语和引语外的介绍时，不能把引语当成推算结果改掉', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    const quoted = '资料称“' + population + '”';
    const draft = content.replace(population, quoted);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [{
      kind: 'calculation', before: quoted, after: '资料称“占25%至30%。”', quote: population,
    }] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(), input: { ...input, content: draft } });
    expect(result.output).toMatchObject({ content: draft });
  });

  it.each([
    ['据报告“总共20次，成功5次，成功率20%。”，附录另有数据。', '成功率20%。”'],
    ['据报告「总共20次，成功5次，成功率20%。」，附录另有数据。', '「总共20次，成功5次，成功率20%'],
    ['据报告"总共20次，成功5次，成功率20%。"，附录另有数据。', '20%。"'],
    ['总共20次，成功5次，成功率20%。', '20%'],
    ['据报告‘总共20次，成功5次，成功率20%。’', '20%'],
    ["据报告'总共20次，成功5次，成功率20%。'", '20%'],
    ['- 总共20次，成功5次，成功率20%。', '20%'],
    ['据报告：总共20次，成功5次，成功率20%。', '20%'],
    ['**总共20次，成功5次，成功率20%。**', '20%'],
    ['- 总共20次，成功5次，成功率**20%**。', '20%'],
    ['报告中写着“总共20次，成功5次，成功率**20%**。”', '20%'],
  ])('局部替换不能利用截断标点改写有出处的原句 %s', async (line, before) => {
    isWebSearchConfigured.mockReturnValue(false);
    const draft = content + '\n\n' + line;
    const chunks = [{ text: '总共20次，成功5次，成功率20%。' }];
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [{
      kind: 'calculation', before, after: before.replace('20%', '25%'), quote: '总共20次，成功5次',
    }] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(),
      input: { ...input, content: draft, relevantChunks: chunks } });
    expect(result.output).toMatchObject({ content: draft });
  });

  it('无关分块恰好有同一百分比时仍能纠正正文推算，保留同段原话', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    const line = '据报告“总共20次，成功5次”，由此计算成功率20%。';
    const draft = content + '\n\n' + line;
    const chunks = [{ text: '总共20次，成功5次' }, { text: '另一次调查的响应率是20%。' }];
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [
      { kind: 'calculation', before: '20%', after: '25%', quote: '总共20次，成功5次' },
    ] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(),
      input: { ...input, content: draft, relevantChunks: chunks } });
    expect(result.output).toMatchObject({ content: draft.replace('20%', '25%') });
  });

  it.each([
    ['总共20次，成功5次，成功率$20\\%$。', '$20\\%$'],
    ['| 数据 | 备注 |\n| --- | --- |\n| 总共20次，成功5次 | 20% |', '20%'],
    ['| 次数 | 成功 | 占比 |\n| --- | --- | --- |\n| 20 | 5 | 20% |', '20%'],
    ['总共20次，成功5次\n\n$$\n20\\%\n$$', '20\\%'],
  ])('不能改写与来源一致的公式、引语或表格行 %s', async (source, before) => {
    isWebSearchConfigured.mockReturnValue(false);
    const draft = content + '\n\n' + (source.includes('\n') ? source : '原文：“' + source + '”');
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [{
      kind: 'calculation', before, after: before.replace('20', '25'),
      quote: source.includes('总共') ? '总共20次，成功5次' : '| 20 | 5 |',
    }] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(),
      input: { ...input, content: draft, relevantChunks: [{ text: source }] } });
    expect(result.output).toMatchObject({ content: draft });
  });

  it.each(['20%', '$20\\%$'])('仍可修正自己推导的表格结果 %s，保留照录的条件和其余各行', async before => {
    isWebSearchConfigured.mockReturnValue(false);
    const premise = '总共20次，成功5次';
    const draft = content + '\n\n| 数据 | 推导 |\n| --- | --- |\n| ' + premise + ' | ' + before + ' |\n| 未测 | 未知 |';
    const after = before.replace('20', '25');
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [{ kind: 'calculation', before, after, quote: premise }] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(),
      input: { ...input, content: draft, relevantChunks: [{ text: premise }, { text: '另一实验有' + before + '缺测。' }] } });
    expect(result.output).toMatchObject({ content: draft.replace(before, after) });
  });

  it.each([
    ['> $5/20=20\\%$', '$5/20=20\\%$'],
    ['> 5/20=20%', '5/20=20%'],
    ['5/20=20%', '5/20=20%'],
    ['据资料，$5/20=20\\%$。', '$5/20=20\\%$'],
    ['报告称“5/20=20%”。', ''],
    ['> 5/20=20%', ''],
  ])('纯数字原式或明确引文不能改写 %s 材料 %s', async (line, source) => {
    isWebSearchConfigured.mockReturnValue(false);
    const draft = content + '\n\n原文如下。\n\n' + line;
    const before = line.includes('$') ? '20\\%' : '20%';
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [{
      kind: 'calculation', before, after: before.replace('20', '25'), quote: '5/20',
    }] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(),
      input: { ...input, content: draft, relevantChunks: source ? [{ text: source }] : [] } });
    expect(result.output).toMatchObject({ content: draft });
  });

  it('没有引文和材料时保留自行推导的算式纠错能力', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    const draft = content + '\n\n自行推导，5/20=20%。';
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [
      { kind: 'calculation', before: '20%', after: '25%', quote: '5/20' },
    ] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(), input: { ...input, content: draft, relevantChunks: [] } });
    expect(result.output).toMatchObject({ content: draft.replace('20%', '25%') });
  });

  it.each([
    ['自行复算，15/20=20%。', '5/20=20%', '15/20', '75%'],
    ['5/20=20%', '15/20=20%', '5/20', '25%'],
    ['自行复算，1.5/20=20%。', '5/20=20%', '1.5/20', '7.5%'],
    ['5/20=20%', '1.5/20=20%', '5/20', '25%'],
    ['自行复算，15/20=20%', '15/20=2', '15/20', '75%'],
  ])('材料与正文中的数字要完整匹配 %s 及 %s', async (line, source, quote, after) => {
    isWebSearchConfigured.mockReturnValue(false);
    const draft = content + '\n\n' + line;
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [{ kind: 'calculation', before: '20%', after, quote }] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(),
      input: { ...input, content: draft, relevantChunks: [{ text: source }] } });
    expect(result.output).toMatchObject({ content: draft.replace('20%', after) });
  });

  it.each([
    ['5/20=20%', '据报告，5/20=20%。'],
    ['5/20=20%', '据报告，5/20=20%'],
    ['> 5/20=20%', '据报告，5/20=20%。'],
    ['- 5/20=20%', '据报告，5/20=20%。'],
    ['5/20=20%；', '据报告，5/20=20%。'],
    ['总共20次，成功5次，成功率20%', '报告指出，总共20次，成功5次，成功率20%。'],
    ['第一项。\n总共20次，成功5次，成功率20%\n第二项。', '报告指出，总共20次，成功5次，成功率20%，计算另见下文。'],
    ['总共20次，成功5次，成功率20%。', '报告指出，总共20次，成功5次，成功率20%'],
  ])('不依赖来源行末标点保护前面加了引导语的整句 %s', async (source, line) => {
    isWebSearchConfigured.mockReturnValue(false);
    const draft = content + '\n\n' + line;
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [
      { kind: 'calculation', before: '20%', after: '25%', quote: line.includes('总共') ? '总共20次，成功5次' : '5/20' },
    ] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(),
      input: { ...input, content: draft, relevantChunks: [{ text: source }] } });
    expect(result.output).toMatchObject({ content: draft });
  });

  it.each(['20%', '**20%**'])('材料本身含强调标记，正文中相同的引语仍受保护 %s', async percent => {
    isWebSearchConfigured.mockReturnValue(false);
    const draft = content + '\n\n据报告“总共20次，成功5次，成功率' + percent + '。”';
    const chunks = [{ text: '- 总共20次，成功5次，成功率**20%**。' }];
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [
      { kind: 'calculation', before: '20%', after: '25%', quote: '总共20次，成功5次' },
    ] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(),
      input: { ...input, content: draft, relevantChunks: chunks } });
    expect(result.output).toMatchObject({ content: draft });
  });

  it.each([
    ['> 普通引用，1 + 1 = 3', '> 普通引用，1 + 1 = 3'],
    ['> [!example] 试算\n> 1 + 1 = 3\n\n结论。', '> 1 + 1 = 3\n\n结论。'],
    ['> [!example] 试算\n> 1 + 1 = 3\n结论。', '> 1 + 1 = 3\n结论。'],
    ['~~~md\n> [!example] 试算\n> 1 + 1 = 3\n~~~', '> 1 + 1 = 3'],
  ])('学习辅助的修订不能越过引用边界或修改代码 %s', async (section, before) => {
    isWebSearchConfigured.mockReturnValue(false);
    const draft = content + '\n\n' + section;
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [
      { kind: 'aid', before, after: '', quote: '1 + 1' },
    ] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(), input: { ...input, content: draft } });
    expect(result.output).toMatchObject({ content: draft });
  });

  it('可删除学习辅助内的错误句，保留相邻段落及换行', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    const sentence = '> 1 + 1 = 3';
    const draft = content + '\n\n> [!example] 试算\r\n> 前提\r\n' + sentence + '\r\n\r\n结论。';
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [
      { kind: 'aid', before: sentence, after: '', quote: '1 + 1' },
    ] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(), input: { ...input, content: draft } });
    expect(result.output).toMatchObject({ content: draft.replace(sentence, '') });
  });

  it('不能借修订学习辅助在引用外插入新正文', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    const sentence = '> 1 + 1 = 3';
    const draft = content + '\n\n> [!example] 试算\n' + sentence + '\n\n结论。';
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [
      { kind: 'aid', before: sentence, after: '> 1 + 1 = 2\n\n无关的说法。', quote: '1 + 1' },
    ] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(), input: { ...input, content: draft } });
    expect(result.output).toMatchObject({ content: draft });
  });

  const quiz = '> [!quiz] 试算\n> 一加一等于几？\n>\n> ---\n>\n> 结果等于三。';
  it.each([
    ['aid', '', '\n答案应为二。'],
    ['aid', '', '\r\n答案应为二。'],
    ['source', '正确结果是二。\n\n', '答案应为二。'],
    ['source', '> 正确结果是二。\n\n', '答案应为二。'],
  ])('保留原题内未选中的答案，包括没有引用标记的续行 %s %s %s', async (kind, after, suffix) => {
    isWebSearchConfigured.mockReturnValue(false);
    const draft = content + '\n\n' + quiz + suffix + '\n\n正文。';
    const quote = kind === 'aid' ? '一加一' : '正确结果是二。';
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [{ kind, before: '> 结果等于三。', after, quote }] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(),
      input: { ...input, content: draft, relevantChunks: [{ text: '正确结果是二。' }] } });
    expect(result.output).toMatchObject({ content: draft });
  });

  it.each(['分隔符被吞', '答案图跨区', '整题移图', '首条变标题', '保留数量挪动答案'])('网页核查不能使答案泄露或登记该引用，%s', async choice => {
    const image = choice === '答案图跨区' || choice === '整题移图';
    const marker = '\n>\n> ---\n>';
    const question = '> 给出结果。';
    const picture = '> ![答案](/api/assets/s/a.webp)';
    const answer = '\n> 答案：丁。';
    const head = '> [!quiz] 自测\n', tail = marker + '\n> 解析：略。';
    const move = (part: string) => choice === '整题移图' ? head + part + tail : part;
    const both = choice === '首条变标题' || choice === '保留数量挪动答案';
    const before = move(question + marker + (both ? answer + marker : image ? answer + '\n' + picture : ''));
    const changes: Record<string, string> = {
      '首条变标题': '\n> ---\n>' + answer + marker,
      '保留数量挪动答案': answer + marker + marker,
      '分隔符被吞': '\n>\n> \\[\n>\n> ---\n> \\]\n>',
    };
    const changed = changes[choice] ?? '\n' + picture + marker + answer;
    const after = move('> 给出正确结果。' + changed);
    const draft = content + '\n\n' + (both ? head + '>\n' + before + '\n> 解析：略。'
      : choice === '整题移图' ? before : head + before + (image ? '' : answer) + tail);
    const snippet = '正确结果是丁。';
    isWebSearchConfigured.mockReturnValue(true);
    webSearch.mockResolvedValue([{ ...hit, snippet }]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: before }] } })
      .mockResolvedValueOnce({ output: { edits: [{ before, after, citations: [{ url: hit.url, quote: snippet }] }] } });
    const ctx = makeCtx();
    const put = vi.fn();
    ctx.checkpoint = { putCitedSources: put } as unknown as AgentContext['checkpoint'];
    const result = await runPageVerification({ resolveSkill, ctx, input: { ...input, content: draft, relevantChunks: [] } });
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
    expect(result.output).toMatchObject({ content: draft });
    expect(ctx.citedSources?.has(hit.url)).toBe(false);
    expect(put).not.toHaveBeenCalled();
  });

  it.each(['\n', '\r\n', '\n\n下一段。'])('答案行含尾部选区 %j 时，网页修订不能移出题框或登记出处', async tail => {
    const old = '> 答案：20%。';
    const before = old + tail;
    const draft = content + '\n\n> [!quiz] 自测\n> 问题。\n>\n> ---\n>\n' + before + '\n';
    isWebSearchConfigured.mockReturnValue(true);
    webSearch.mockResolvedValue([{ ...hit, snippet: '勘误，正确结果是25%。' }]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: before }] } })
      .mockResolvedValueOnce({ output: { edits: [
        { before, after: '答案：25%。' + tail, citations: [{ url: hit.url, quote: '25%' }] },
      ] } });
    const ctx = makeCtx();
    const put = vi.fn();
    ctx.checkpoint = { putCitedSources: put } as unknown as AgentContext['checkpoint'];
    const result = await runPageVerification({ resolveSkill, ctx, input: { ...input, content: draft, relevantChunks: [] } });
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
    expect(result.output).toMatchObject({ content: draft });
    expect(ctx.citedSources?.size).toBe(0);
    expect(put).not.toHaveBeenCalled();
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({
      outcome: 'unverified', searched: 1, matched: 1, cited: 0,
    }));
  });

  it('题前正文与答案修订长度可变，不能错用原题的绝对位置拒绝修订', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    const draft = content + '\n\n' + quiz + '答案应为二。\n\n正文。';
    const before = '> 结果等于三。';
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [edits[2], {
      kind: 'aid', before, after: '> 经计算，结果等于二。', quote: '一加一',
    }] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(), input: { ...input, content: draft } });
    expect(result.output).toMatchObject({ content: draft.replace(broad, narrow).replace(before, '> 经计算，结果等于二。') });
  });

  it.each(['答案应为二。', '\n> 答案应为二。'])('删除题内错误句后，未选择的答案仍在原题引用内 %s', async suffix => {
    isWebSearchConfigured.mockReturnValue(false);
    const draft = content + '\n\n' + quiz + suffix + '\n\n正文。';
    const before = '> 结果等于三。';
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [
      { kind: 'aid', before, after: '', quote: '一加一等于几' },
    ] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(), input: { ...input, content: draft } });
    expect(result.output).toMatchObject({ content: draft.replace(before, suffix.startsWith('\n') ? '>' : '> ') });
  });

  it.each(['> [!quiz] 试算', '> ---'])('删除题内局部文字不能破坏题型或答案分隔符 %s', async before => {
    isWebSearchConfigured.mockReturnValue(false);
    const draft = content + '\n\n' + quiz + '答案应为二。\n\n正文。';
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [
      { kind: 'aid', before, after: '', quote: '一加一等于几' },
    ] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(), input: { ...input, content: draft } });
    expect(result.output).toMatchObject({ content: draft });
  });

  it('可以纠正根据页面数字推导出的结果和学习辅助中的说明，保留未选中的文字', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    const calculation = '一共20次，成功5次，算得成功率20%。';
    const example = '> 失败率也为20%。';
    const draft = content + '\n\n' + calculation + '\n\n> [!example] 失败率\n' + example;
    const quote = '一共20次，成功5次';
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [
      { kind: 'calculation', before: '成功率20%', after: '成功率25%', quote },
      { kind: 'aid', before: example, after: '> 失败率为75%。', quote },
    ] } });
    const result = await runPageVerification({ resolveSkill, ctx: makeCtx(), input: { ...input, content: draft } });
    expect(result.output).toMatchObject({ content: draft.replace('成功率20%', '成功率25%').replace(example, '> 失败率为75%。') });
  });

  it('筛选出的断言无法唯一定位或已被本地改动覆盖时，不占用搜索额度', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const invalid = ['缺失原句', 'title: Quicksort', '。', broad, narrow, population].map((excerpt, i) => ({
      ...claim, excerpt, query: '无效' + i,
    }));
    webSearch.mockResolvedValue([hit]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits, doubtfulClaims: [...invalid, claim] } })
      .mockResolvedValueOnce({ output: { edits: [change] } });
    const result = await run();
    expect(webSearch).toHaveBeenCalledOnce();
    expect(webSearch).toHaveBeenCalledWith(claim.query);
    expect(runAgentLoop.mock.calls[1][0].input.evidence).toEqual([{ ...claim, results: [hit] }]);
    expect((result.output as { content: string }).content).toContain(change.after);
  });

  it('筛选修订未改变正文时不声称保留了本地修改', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    runAgentLoop.mockResolvedValueOnce({ output: {
      edits: [{ ...edits[2], after: broad }], doubtfulClaims: [{ ...claim, excerpt: broad }],
    } });
    const ctx = makeCtx();
    expect((await run(ctx)).output).toMatchObject({ content });
    expect(webSearch).not.toHaveBeenCalled();
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), { slug: input.slug, outcome: 'unverified' });
  });

  it('两处原文被本地修订互换时，不能把甲的网页证据用在乙，也不浪费搜索名额', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const draft = content + '\n\n甲成立于2019年。乙成立于2020年。';
    const corrected = '甲成立于2020年。乙成立于2019年。';
    const swap = [
      { kind: 'source', before: '甲成立于2019年', after: '甲成立于2020年', quote: '甲成立于2020年' },
      { kind: 'source', before: '乙成立于2020年', after: '乙成立于2019年', quote: '乙成立于2019年' },
    ];
    const company = { title: '甲', url: 'https://example.org/a', snippet: '甲成立于2021年。' };
    webSearch.mockResolvedValue([company]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: swap, doubtfulClaims: [
      { excerpt: '2019年', query: '甲', reason: '核实甲的创办日期' },
    ] } }).mockResolvedValueOnce({ output: { edits: [{
      before: '2019年', after: '2021年', citations: [{ url: company.url, quote: '甲成立于2021年' }],
    }] } });
    const ctx = makeCtx();
    const result = await runPageVerification({ resolveSkill, ctx,
      input: { ...input, content: draft, relevantChunks: [{ text: corrected }] } });
    expect(result.output).toMatchObject({ content: content + '\n\n' + corrected });
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), {
      slug: input.slug, outcome: 'unverified', localRevised: true,
    });
    expect(webSearch).not.toHaveBeenCalled();
    expect(ctx.citedSources?.size).toBe(0);
  });

  it.each([
    '[实验](https://doc.example/v1)',
    '![示意](/api/assets/a/v1.webp)',
    '[实验][doc]\n\n[doc]: https://doc.example/v1',
    '[附件](./v1.pdf)',
    '[[v1|引用]]',
  ])('命中网页也不能通过片段替换改变链接或图片目标 %s', async target => {
    isWebSearchConfigured.mockReturnValue(true);
    const draft = content + '\n\n' + target;
    const doc = { title: '版本', url: 'https://doc.example/v2', snippet: '应采用 v2。' };
    webSearch.mockResolvedValue([doc]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: 'v1' }] } })
      .mockResolvedValueOnce({ output: { edits: [
        { before: 'v1', after: 'v2', citations: [{ url: doc.url, quote: '应采用 v2' }] },
      ] } });
    const ctx = makeCtx();
    const result = await runPageVerification({ resolveSkill, ctx, input: { ...input, content: draft } });
    expect(result.output).toMatchObject({ content: draft });
    expect(ctx.citedSources?.size).toBe(0);
  });

  it('本地修订传给网页核查，图注只改对应断言，记录原始检索信息', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    webSearch.mockResolvedValue([hit]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits, doubtfulClaims: [claim] } })
      .mockResolvedValueOnce({ output: { edits: [change] } });
    const ctx = makeCtx();
    const result = await run(ctx);
    expect(runAgentLoop.mock.calls[1][0].input).toMatchObject({ content: local, evidence: [{ ...claim, results: [hit] }] });
    const page = parseFrontmatter((result.output as { content: string }).content);
    expect(page.body).toBe(parseFrontmatter(local).body.replace(caption, change.after));
    expect(page.data.sources).toEqual([hit.url]);
    expect(ctx.citedSources?.get(hit.url)).toMatchObject({ title: hit.title, fallbackContent: hit.snippet });
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
  });

  it('同一网址的不同搜索摘录按实际引用匹配，保留支持该句的那一条', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    webSearch.mockResolvedValue([{ ...hit, snippet: '无关的段落' }, hit]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [claim] } })
      .mockResolvedValueOnce({ output: { edits: [change] } });
    const ctx = makeCtx();
    const result = await run(ctx);
    expect((result.output as { content: string }).content).toContain(change.after);
    expect(ctx.citedSources?.get(hit.url)?.fallbackContent).toBe(hit.snippet);
  });

  it('同一网址为不同原句提供证据时，按网址计数并在断点中保留所有采用的摘录', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const another = { ...hit, snippet: '摘要和表 2 报告 41.8，正文报告 41.0。' };
    webSearch.mockImplementation(async q => q === claim.query ? [hit] : [another]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [
      claim, { ...claim, excerpt: control, query: '实验数据' },
    ] } }).mockResolvedValueOnce({ output: { edits: [change, {
      before: control, after: control, citations: [
        { url: hit.url, quote: '报告 41.8' }, { url: hit.url, quote: '报告 41.0' },
      ],
    }] } });
    const ctx = makeCtx();
    const putCitedSources = vi.fn();
    ctx.checkpoint = { putCitedSources } as unknown as AgentContext['checkpoint'];
    const result = await run(ctx);
    expect(parseFrontmatter((result.output as { content: string }).content).data.sources).toEqual([hit.url]);
    expect(putCitedSources).toHaveBeenCalledWith([expect.objectContaining({
      url: hit.url, fallbackContent: hit.snippet + '\n\n' + another.snippet,
    })]);
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({ cited: 1 }));
  });

  it('无网页命中时，自检与异常回落都从已修订稿开始', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    webSearch.mockResolvedValue([]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits, doubtfulClaims: [claim] } })
      .mockRejectedValueOnce(new Error('offline'));
    const ctx = makeCtx();
    expect((await run(ctx)).output).toMatchObject({ content: local });
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), {
      slug: input.slug, outcome: 'unverified', localRevised: true, flagged: 1, searched: 1, matched: 0, cited: 0,
    });
    expect(runAgentLoop.mock.calls[1][0].input.content).toBe(local);
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
  });

  it('同一篇的另一处命中不能支持当前断言，拒绝伪摘录、未选句和无据修改', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const other = { ...hit, url: 'https://example.org/unrelated' };
    webSearch.mockImplementation(async q => q === claim.query ? [hit] : [other]);
    for (const invalid of [
      { ...change, citations: [{ url: other.url, quote: other.snippet }] },
      { ...change, citations: [{ url: hit.url, quote: 'not in the returned text' }] },
      { ...change, citations: [{ url: hit.url, quote: '  ' }] },
      { ...change, before: control },
      { ...change, citations: [] },
      { ...change, after: '  ' },
      { ...change, after: '[外链](https://example.org/extra)' },
    ]) {
      const ctx = makeCtx();
      runAgentLoop.mockResolvedValueOnce({ output: { edits, doubtfulClaims: [
        claim, { ...claim, query: 'unrelated', excerpt: 'Body prose.' },
      ] } }).mockResolvedValueOnce({ output: { edits: [invalid] } });
      expect((await run(ctx)).output).toMatchObject({ content: local });
      expect(ctx.citedSources?.size).toBe(0);
      expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({
        outcome: 'unverified', localRevised: true, searched: 2, matched: 2, cited: 0,
      }));
    }
  });

  it('保留有依据的不同版本读数，可以只增加对应出处', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const paper = { url: 'https://example.org/table', title: 'table', snippet: 'table 2 reports 41.8' };
    const prose = { url: 'https://example.org/prose', title: 'prose', snippet: 'section 6.1 reports 41.0' };
    webSearch.mockResolvedValue([paper, prose]);
    runAgentLoop.mockResolvedValueOnce({ output: { edits: [], doubtfulClaims: [{ ...claim, excerpt: control }] } })
      .mockResolvedValueOnce({ output: { edits: [{ before: control, after: control, citations: [
        { url: paper.url, quote: 'reports 41.8' }, { url: prose.url, quote: 'reports 41.0' },
      ] }] } });
    const result = await run();
    const page = parseFrontmatter((result.output as { content: string }).content);
    expect(page.body).toBe(parseFrontmatter(content).body);
    expect(page.data.sources).toEqual([paper.url, prose.url]);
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

describe('回退核查修订时保留独立且通过校验的建议', () => {
  const local = { before: '甲组是 9。', after: '甲组是 11。', kind: 'source', quote: '甲组共 11 人。' };
  const illegal = { before: '乙组是 8。', after: '乙组是 `10`。', kind: 'source', quote: '乙组共 10 人。' };
  const last = { before: '丙组是 6。', after: '丙组是 7。' };
  const source = { text: '甲组共 11 人。乙组共 10 人。' };
  const content = [PAGE_MD, local.before, illegal.before, last.before].join('\n\n');
  const input = baseInput({ content, relevantChunks: [source] });
  const localDone = content.replace(local.before, local.after);
  const ctxFor = () => Object.assign(makeCtx(), { checkpoint: { putCitedSources: vi.fn() } });
  const triage = (edits: unknown[], claims: Array<{ before: string }>) => ({
    output: { edits, doubtfulClaims: claims.map(({ before }) => ({ excerpt: before, query: before, reason: '分组' })) },
    runId: 'triage', tokensUsed: 98, stepCount: 1, cacheHitTokens: 12,
  });
  const counts = { acceptedEdits: 1, rejectedEdits: 1 };
  it.each([false, true])('本地核查只用一次调用，保留实际用量和拒绝条数，开启外查 %s', async on => {
    const ctx = ctxFor();
    isWebSearchConfigured.mockReturnValue(on);
    runAgentLoop.mockResolvedValueOnce(triage([local, illegal], []));
    const result = await runPageVerification({ ctx, resolveSkill, input });
    expect(result).toMatchObject({ output: { content: localDone }, tokensUsed: 98, cacheHitTokens: 12 });
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({ ...counts, outcome: 'self' }));
    expect(ctx.checkpoint.putCitedSources).not.toHaveBeenCalled();
    expect(runAgentLoop).toHaveBeenCalledTimes(1);
    expect(webSearch).not.toHaveBeenCalled();
  });

  it('正文与受保护的题内断言共同回退，只报告独立采纳的修改', async () => {
    const ctx = ctxFor();
    isWebSearchConfigured.mockReturnValue(false);
    const prose = '该班达标线低于 30 分。';
    const aid = '> 如何理解“达标线低于 30 分”？';
    const draft = [PAGE_MD, local.before, prose, '> [!quiz] 思考\n' + aid + '\n>\n> ---\n>\n> 需要查看原表。'].join('\n\n');
    const edits = [
      { ...local, before: prose, after: prose.replace('低于', '不高于') },
      { before: aid, after: aid.replace('低于', '不高于'), kind: 'aid', quote: 'Body prose.' },
      local,
    ];
    runAgentLoop.mockResolvedValueOnce(triage(edits, []));
    const result = await runPageVerification({ ctx, resolveSkill, input: { ...input, content: draft } });
    expect(result.output).toMatchObject({ content: draft.replace(local.before, local.after) });
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({
      acceptedEdits: 1, rejectedEdits: 2, outcome: 'self',
    }));
    expect(runAgentLoop).toHaveBeenCalledOnce();
    expect(webSearch).not.toHaveBeenCalled();
  });

  it('筛选排除已采用片段，未采用片段仍可外查。仅为有依据且真正保留的建议补源', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const ctx = ctxFor();
    const accepted = { url: 'https://example.org/c', title: '丙', snippet: '丙组共 7 人。' };
    const rejected = { url: 'https://example.org/b', title: '乙', snippet: '乙组共 10 人。' };
    webSearch.mockResolvedValueOnce([rejected]).mockResolvedValueOnce([accepted]);
    const edits = [illegal, last].map((e, i) => ({
      before: e.before, after: e.after,
      citations: [{ url: i ? accepted.url : rejected.url, quote: i ? accepted.snippet : rejected.snippet }],
    }));
    runAgentLoop.mockResolvedValueOnce(triage([local, illegal], [local, illegal, last]))
      .mockResolvedValueOnce({ output: { edits }, tokensUsed: 42 });
    const result = await runPageVerification({ ctx, resolveSkill, input });
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
    expect(webSearch.mock.calls.map(args => args[0])).toEqual([illegal.before, last.before]);
    expect(runAgentLoop.mock.calls[1][0].input.content).toBe(localDone);
    const parsed = parseFrontmatter((result.output as { content: string }).content);
    expect(parsed.body).toBe(parseFrontmatter(localDone.replace(last.before, last.after)).body);
    expect(parsed.data.sources).toEqual([accepted.url]);
    expect([...ctx.citedSources!.keys()]).toEqual([accepted.url]);
    expect(ctx.checkpoint.putCitedSources).toHaveBeenCalledWith([
      expect.objectContaining({ url: accepted.url, fallbackContent: accepted.snippet }),
    ]);
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({
      acceptedEdits: 2, rejectedEdits: 2, outcome: 'searched', flagged: 3, searched: 2, matched: 2, cited: 1,
    }));
  });

  it('外查全拒绝时继续保留已采纳的本地部分及准确计数', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const ctx = ctxFor();
    webSearch.mockResolvedValueOnce([{ url: 'https://example.org/b', title: '乙', snippet: '乙组共 10 人。' }]);
    runAgentLoop.mockResolvedValueOnce(triage([local, illegal], [illegal]))
      .mockResolvedValueOnce({ output: { edits: [{ ...illegal, citations: [] }] } });
    const result = await runPageVerification({ ctx, resolveSkill, input });
    expect(result.output).toMatchObject({ content: localDone });
    expect(ctx.checkpoint.putCitedSources).not.toHaveBeenCalled();
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({
      outcome: 'unverified', localRevised: true, acceptedEdits: 1, rejectedEdits: 2, cited: 0,
    }));
  });

  it('零命中后的自检继承筛选计数，只有一次后续调用', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const ctx = ctxFor();
    webSearch.mockResolvedValueOnce([]);
    runAgentLoop.mockResolvedValueOnce(triage([local, illegal], [illegal]))
      .mockResolvedValueOnce({ output: { edits: [{ ...illegal, after: '乙组是 10。' }] } });
    const result = await runPageVerification({ ctx, resolveSkill, input });
    expect(runAgentLoop).toHaveBeenCalledTimes(2);
    expect(result.output).toMatchObject({ content: localDone.replace(illegal.before, '乙组是 10。') });
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({
      outcome: 'self', matched: 0, acceptedEdits: 2, rejectedEdits: 1,
    }));
  });

  it('局部恢复只剩原样建议时保留未核查状态，不能报出采纳条数', async () => {
    isWebSearchConfigured.mockReturnValue(false);
    const ctx = ctxFor();
    runAgentLoop.mockResolvedValueOnce(triage([{ ...local, after: local.before }, illegal], []));
    const result = await runPageVerification({ ctx, resolveSkill, input });
    expect(result.output).toMatchObject({ content });
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), { outcome: 'unverified', slug: input.slug });
  });

  it('局部恢复中的原样建议不阻止外查，保留原句并补网页依据仍计一次', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const ctx = ctxFor();
    const hit = { url: 'https://example.org/c', title: '丙', snippet: last.before };
    const noChange = { ...local, before: last.before, after: last.before };
    webSearch.mockResolvedValueOnce([hit]);
    runAgentLoop.mockResolvedValueOnce(triage([local, noChange, illegal], [last]))
      .mockResolvedValueOnce({ output: { edits: [{
        before: last.before, after: last.before, citations: [{ url: hit.url, quote: last.before }],
      }] } });
    const result = await runPageVerification({ ctx, resolveSkill, input });
    expect(webSearch).toHaveBeenCalledTimes(1);
    expect(webSearch).toHaveBeenCalledWith(last.before);
    expect((result.output as { content: string }).content).toContain(local.after);
    expect(ctx.citedSources?.has(hit.url)).toBe(true);
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({
      outcome: 'searched', acceptedEdits: 2, rejectedEdits: 2, cited: 1,
    }));
  });


  it('筛选整批通过的原样建议保留防重区间，网页建议被拒时不报告虚假采纳', async () => {
    isWebSearchConfigured.mockReturnValue(true);
    const ctx = ctxFor();
    const noop = { ...local, after: local.before };
    const hit = { url: 'https://example.org/c', title: '丙', snippet: last.before };
    webSearch.mockResolvedValueOnce([hit]);
    runAgentLoop.mockResolvedValueOnce(triage([noop], [noop, last]))
      .mockResolvedValueOnce({ output: { edits: [{ ...last, citations: [{ url: hit.url, quote: '错配' }] }] } });
    const result = await runPageVerification({ ctx, resolveSkill, input });
    expect(webSearch).toHaveBeenCalledTimes(1);
    expect(webSearch).toHaveBeenCalledWith(last.before);
    expect(result.output).toMatchObject({ content });
    expect(ctx.checkpoint.putCitedSources).not.toHaveBeenCalled();
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), {
      slug: input.slug, outcome: 'unverified', flagged: 2, searched: 1, matched: 1, cited: 0,
    });
  });

  it.each([true, false])('整批通过时只统计实际改动，保留防重范围，已配置外查 %s', async on => {
    isWebSearchConfigured.mockReturnValue(on);
    const ctx = ctxFor();
    const noop = { ...illegal, after: illegal.before };
    runAgentLoop.mockResolvedValueOnce(triage([local, noop], []));
    const result = await runPageVerification({ ctx, resolveSkill, input });
    expect(result.output).toMatchObject({ content: localDone });
    expect(webSearch).not.toHaveBeenCalled();
    expect(ctx.emit).toHaveBeenCalledWith('ingest:verify', expect.any(String), expect.objectContaining({
      outcome: 'self', acceptedEdits: 1, rejectedEdits: 1,
    }));
  });
});
