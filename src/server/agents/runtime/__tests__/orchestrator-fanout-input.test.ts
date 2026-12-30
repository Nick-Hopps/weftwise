import { describe, it, expect, vi } from 'vitest';
import { buildFanoutInput, selectRelevantExistingPagesForFanout, EXISTING_PAGES_FANOUT_TOP_K } from '../orchestrator';
import type { AgentContext } from '../../types';

// buildFanoutInput 仅用到 ctx.emit 与 ctx.chunkStore（item.sourceRefs 为空时不读 chunkStore）
function stubCtx(overrides: Record<string, unknown> = {}): AgentContext {
  return {
    emit: () => {},
    chunkStore: new Map(),
    subject: { id: 'subj-1' },
    ...overrides,
  } as unknown as AgentContext;
}

function manyExistingPages(n: number): Array<{ slug: string; title: string; summary: string }> {
  return Array.from({ length: n }, (_, i) => ({ slug: `page-${i}`, title: `Page ${i}`, summary: `about page ${i}` }));
}

describe('buildFanoutInput', () => {
  it('主题描述与重新增益背景仅供教学，核查输入不包含这些字段', async () => {
    const carry = { subjectSlug: 's', readerContext: '初学者', profileHint: '模拟背景' };
    const item = { slug: 'a', sourceRefs: [] };
    const writing = await buildFanoutInput(carry, item, stubCtx(), { kind: 'fanout' });
    expect(writing).toMatchObject({ readerContext: '初学者' });
    const verify = await buildFanoutInput(carry, item, stubCtx(), { kind: 'verify' });
    expect(verify).not.toHaveProperty('readerContext');
    expect(verify).not.toHaveProperty('profileHint');
  });

  it('把 expositionDirective 与 augmentationDirective 一并注入每页输入', async () => {
    const carry = {
      subjectSlug: 'general',
      existingPages: [],
      plan: { pages: [] },
      languageDirective: 'LANG',
      augmentationDirective: 'AUG',
      expositionDirective: 'EXPO',
    };
    const item = { slug: 'foo', title: 'Foo', sourceRefs: [] };
    const out = (await buildFanoutInput(carry, item, stubCtx(), {})) as Record<string, unknown>;
    expect(out.expositionDirective).toBe('EXPO');
    expect(out.augmentationDirective).toBe('AUG');
    expect(out.slug).toBe('foo');
  });

  // T2.2：大库场景下 existingPages 注入须裁剪为相关子集，而不是整份透传。
  it('T2.2: 大库场景下每页注入的 existingPages 条数有界（≤ topK + 引用数 + 自身）', async () => {
    const existingPages = manyExistingPages(150);
    const retrieveRelevantPages = vi.fn().mockResolvedValue(
      existingPages.slice(0, EXISTING_PAGES_FANOUT_TOP_K).map((p) => p.slug),
    );
    const carry = {
      subjectSlug: 'general',
      existingPages,
      plan: { pages: [] },
    };
    const item = { slug: 'brand-new', title: 'Brand New', summary: 'no links here', sourceRefs: [] };
    const assertCanDispatch = vi.fn();
    const out = (await buildFanoutInput(carry, item, stubCtx({ retrieveRelevantPages, assertCanDispatch }), {})) as Record<string, unknown>;
    const subset = out.existingPages as Array<{ slug: string }>;
    expect(subset.length).toBeLessThanOrEqual(EXISTING_PAGES_FANOUT_TOP_K + 1);
    expect(subset.length).toBeLessThan(existingPages.length);
    expect(retrieveRelevantPages).toHaveBeenCalledWith('subj-1', expect.any(String), EXISTING_PAGES_FANOUT_TOP_K, assertCanDispatch);
  });

  it('T2.2: update 页（slug 命中 existingPages）自身条目必在子集中', async () => {
    const existingPages = manyExistingPages(100);
    const retrieveRelevantPages = vi.fn().mockResolvedValue([]); // 检索命中为空
    const carry = { subjectSlug: 'general', existingPages, plan: { pages: [] } };
    const item = { slug: 'page-42', title: 'Page 42', summary: 'updated content', sourceRefs: [] };
    const out = (await buildFanoutInput(carry, item, stubCtx({ retrieveRelevantPages }), {})) as Record<string, unknown>;
    const subset = out.existingPages as Array<{ slug: string }>;
    expect(subset.some((p) => p.slug === 'page-42')).toBe(true);
  });

  it('T2.2: wikilink 目标页必在子集中（即使检索未命中）', async () => {
    const existingPages = manyExistingPages(100);
    const retrieveRelevantPages = vi.fn().mockResolvedValue([]);
    const carry = { subjectSlug: 'general', existingPages, plan: { pages: [] } };
    const item = { slug: 'brand-new', title: 'Brand New', summary: 'See [[Page 7]] for context', sourceRefs: [] };
    const out = (await buildFanoutInput(carry, item, stubCtx({ retrieveRelevantPages }), {})) as Record<string, unknown>;
    const subset = out.existingPages as Array<{ slug: string }>;
    expect(subset.some((p) => p.slug === 'page-7')).toBe(true);
  });

  it('把本页计划理由里的明确链接带给写作，跳过别的主题、示例代码和保留页', async () => {
    const existingPages = ['training', 'other', 'code', 'index', 'log'].map(slug => ({ slug }));
    const item = {
      slug: 'parsing',
      rationale: '参数沿用 [[general:training#训练|已有配置]]。[[external:other]]、`[[code]]` 和 [[index]] 不是参考页。',
    };
    const retrieveRelevantPages = vi.fn().mockResolvedValue([]);
    const result = await buildFanoutInput({ subjectSlug: 'general', existingPages }, item, stubCtx({ retrieveRelevantPages }), { kind: 'fanout' });
    expect(result).toMatchObject({ existingPages: [{ slug: 'training' }] });
    expect(retrieveRelevantPages).toHaveBeenCalledOnce();
  });

  it('单页已读候选和检索共用 top-K，失效或跨主题标识不挤占名额', async () => {
    const existingPages = manyExistingPages(50);
    const item = { slug: 'new' };
    const ctx = stubCtx({
      job: { type: 'ingest' },
      retrieveRelevantPages: async () => existingPages.slice(0, EXISTING_PAGES_FANOUT_TOP_K).map(p => p.slug),
    });
    const carry = {
      plan: { pages: [item] }, subjectSlug: 'general', existingPages,
      plannerReadSlugs: ['missing', 'outside:page-23', 'page-42', 'page-42', 'page-3'],
    };
    const result = await buildFanoutInput(carry, item, ctx, { kind: 'fanout' }) as typeof carry;
    expect(result.existingPages).toHaveLength(EXISTING_PAGES_FANOUT_TOP_K);
    expect(result.existingPages.map(p => p.slug)).toEqual([
      ...existingPages.slice(0, EXISTING_PAGES_FANOUT_TOP_K - 1).map(p => p.slug), 'page-42',
    ]);
    expect(result).not.toHaveProperty('plannerReadSlugs');
    const many = { ...carry, plan: { pages: [item, { slug: 'another' }] } };
    const ranked = existingPages.slice(0, EXISTING_PAGES_FANOUT_TOP_K);
    expect(await buildFanoutInput(many, item, ctx, { kind: 'fanout' })).toMatchObject({ existingPages: ranked });
    expect(await buildFanoutInput(carry, item, ctx, { kind: 'verify' })).toMatchObject({ existingPages: ranked });
  });

  it('分开读取各字段，只认本页理由中明确指向同主题的页面。已有稿的导航链接保持可见', async () => {
    const item = { slug: 'a', title: '[[bad', summary: 'target]]', rationale: '比较 [[local#例子]]' };
    const existingPages = ['a', 'b', 'local', 'bad-target', 'log', 'index'].map(slug => ({ slug }));
    const carry = {
      plan: { pages: [item, { slug: 'b', rationale: '另见 [[other]]' }] },
      plannerReadSlugs: ['b'],
      subjectSlug: 'general',
      existingPages: [...existingPages, { slug: 'other' }],
      writerOutputs: [{ path: 'wiki/general/a.md', content: '回到 [[index]]，沿用 [[log]]。' }],
    };
    const result = await buildFanoutInput(carry, item, stubCtx({ job: { type: 'ingest' } }),
      { kind: 'fanout', injectPriorPageAs: 'draftContent' });
    expect(result).toMatchObject({ existingPages: ['a', 'local', 'log', 'index'].map(slug => ({ slug })) });
  });

  it('T2.2: 检索函数抛错时回落最小集合（自身+wikilink目标），不使 fanout 失败', async () => {
    const existingPages = manyExistingPages(50);
    const retrieveRelevantPages = vi.fn().mockRejectedValue(new Error('fts 挂了'));
    const emit = vi.fn();
    const carry = { subjectSlug: 'general', existingPages, plan: { pages: [] } };
    const item = { slug: 'page-3', title: 'Page 3', summary: 'See [[Page 9]]', sourceRefs: [] };
    const out = (await buildFanoutInput(carry, item, stubCtx({ retrieveRelevantPages, emit }), {})) as Record<string, unknown>;
    const subset = out.existingPages as Array<{ slug: string }>;
    expect(subset.some((p) => p.slug === 'page-3')).toBe(true);
    expect(subset.some((p) => p.slug === 'page-9')).toBe(true);
    expect(emit).toHaveBeenCalledWith('ingest:warn', expect.stringContaining('existingPages retrieval failed'), expect.any(Object));
  });

  it('T2.2: existingPages 为空时直接返回空，不调用检索', async () => {
    const retrieveRelevantPages = vi.fn();
    const out = await selectRelevantExistingPagesForFanout({
      ctx: stubCtx({ retrieveRelevantPages }),
      item: { slug: 'foo' },
      existingPages: [],
    });
    expect(out).toEqual([]);
    expect(retrieveRelevantPages).not.toHaveBeenCalled();
  });

  it('T2.2: 跨主题 wikilink（[[other-subject:foo]]）不因本 subject 恰有同名 slug 被误纳入', async () => {
    const existingPages = [
      ...manyExistingPages(30),
      { slug: 'foo', title: 'Foo', summary: 'same-slug page in this subject' },
    ];
    const retrieveRelevantPages = vi.fn().mockResolvedValue([]);
    const carry = { subjectSlug: 'general', existingPages, plan: { pages: [] } };
    const item = { slug: 'brand-new', title: 'Brand New', summary: 'See [[other-subject:foo]] and [[Page 5]]', sourceRefs: [] };
    const out = (await buildFanoutInput(carry, item, stubCtx({ retrieveRelevantPages }), {})) as Record<string, unknown>;
    const subset = out.existingPages as Array<{ slug: string }>;
    expect(subset.some((p) => p.slug === 'foo')).toBe(false); // 跨主题目标不纳入
    expect(subset.some((p) => p.slug === 'page-5')).toBe(true); // 本 subject 无前缀链接照常纳入
  });
});

it.each(['paper.md', 'paper.txt'])('核查 %s 的跨块代码使用原来的数字范围，不把未选资料发给模型', async filename => {
  const { prepareIngest } = await import('@/server/services/ingest-prep');
  const { applyVerificationEdits } = await import('../verification-edits');
  const text = ['~~~txt', '只在第一块，额外证据 91%', '甲'.repeat(1050), '- 25%', '余量 135%', '~~~', '', '后文。'].join('\n');
  for (let pass = 0; pass < 2; pass++) {
    const { chunkStore, chunksBySource } = prepareIngest([{ filename, sourceId: 'one', cleanText: text }]);
    const late = chunksBySource.one.find(chunk => chunk.text.includes('- 25%'))!;
    const item = { slug: 'a', sourceRefs: [{ sourceId: 'one', chunkIds: [late.id] }] };
    const page = await buildFanoutInput({}, item, stubCtx({ chunkStore }), { kind: 'verify' }) as {
      relevantChunks: Array<{ id: string; text: string }>;
    };
    expect(JSON.stringify(page)).not.toMatch(/只在第一块|91%/);
    expect(Object.keys(late).sort()).toEqual(['heading', 'id', 'text', 'tokenCount']);
    expect(page.relevantChunks).toEqual([{ id: late.id, text: late.text, heading: late.heading }]);
    const apply = (quote: string) => applyVerificationEdits(
      { ...page, content: '变化率为 20%。' },
      [{ kind: 'source', before: '20%', after: quote, quote }], 'triage',
    );
    expect(() => apply('25%')).toThrow(/evidence/);
    expect(() => apply('91%')).toThrow(/evidence/);
    expect(apply('- 25%').content).toBe('变化率为 - 25%。');
  }
});
