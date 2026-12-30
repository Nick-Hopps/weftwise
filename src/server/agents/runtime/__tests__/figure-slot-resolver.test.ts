import { describe, it, expect, vi } from 'vitest';
import { FIGURE_SLOTS_PER_PAGE, repairFigureCheckpoint, resolveFigureSlotsForPage } from '../figure-slot-resolver';
import { AgentCancelled } from '../errors';
import { createFigureAttemptBudget, generateCheckedFigure, type CheckedFigureInput, type CheckedFigureResult } from '../../tools/builtin/checked-figure';
import type { AgentContext, FigurePageCheckpoint, IngestCheckpoint } from '../../types';
import { countRasterImages, parseFigureSlots } from '@/server/wiki/figure-slot';

/**
 * enrich 阶段开头的填图（spec 2026-12-01-figure-slots「调用方一」）。公共能力用假实现注入，
 * 这里锁的是：哪些图位会送去生成、结果怎么落进正文与暂存区、事件里带什么、续传时不重复生图。
 */

const slot = (caption: string, extra = '') =>
  ['```figure', `caption: ${caption}`, `why: 需要同时看到 ${caption}`, `fallback: ${caption} 的读图要点。`, extra, '---', `- ${caption} 的第一条。`, '```'].filter(Boolean).join('\n');

const page = (...blocks: string[]) => ['---', 'title: T', '---', '', '开头。', '', ...blocks.flatMap((b) => [b, '']), '结尾。', ''].join('\n');

const pass = (input: CheckedFigureInput, n = 1): CheckedFigureResult => ({
  ok: true,
  output: { type: 'image', path: `assets/music/${input.caption}.webp`, url: `/api/assets/music/${input.caption}.webp`, alt: input.caption },
  asset: { path: `assets/music/${input.caption}.webp`, content: 'QUJD', mediaType: 'image/webp' },
  generations: n,
});

function ctxStub(checkpoint?: Partial<IngestCheckpoint>): AgentContext {
  return {
    subject: { id: 's1', slug: 'music' },
    emit: vi.fn(),
    pending: { entries: [] },
    cancelled: () => false,
    budget: { chargeTokens: vi.fn() },
    figureBudget: createFigureAttemptBudget(),
    checkpoint,
  } as unknown as AgentContext;
}

const figureEvents = (ctx: AgentContext) =>
  vi.mocked(ctx.emit).mock.calls.filter(([type]) => type === 'ingest:figure').map(([, , data]) => data as Record<string, unknown>);

describe('resolveFigureSlotsForPage', () => {
  it('没有图位：正文原样返回，不生图、不发事件、不写检查点', async () => {
    const put = vi.fn();
    const ctx = ctxStub({ getFigurePage: () => undefined, putFigurePage: put });
    const generate = vi.fn();
    const draft = page('普通段落。');
    expect(await resolveFigureSlotsForPage({ slug: 'p', draft, ctx, generate })).toBe(draft);
    expect(generate).not.toHaveBeenCalled();
    expect(ctx.emit).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it('通过核查：图位换成带图的 callout，资产按当前页暂存，事件带 why', async () => {
    const ctx = ctxStub();
    const generate = vi.fn(async (input: CheckedFigureInput) => pass(input));
    const out = await resolveFigureSlotsForPage({ slug: 'fretboard', draft: page(slot('八度形状', 'style: diagram\naspect: 16:9')), ctx, generate });

    expect(out).toContain('> [!diagram] 📊 八度形状\n> ![八度形状](/api/assets/music/八度形状.webp)');
    expect(parseFigureSlots(out)).toEqual([]);
    expect(out.startsWith('---\ntitle: T\n---\n\n开头。')).toBe(true);
    expect(out.endsWith('结尾。\n')).toBe(true);

    expect(generate.mock.calls[0][0]).toMatchObject({
      caption: '八度形状', items: ['八度形状 的第一条。'], style: 'diagram', aspectRatio: '16:9', subjectSlug: 'music', budget: ctx.figureBudget,
    });
    expect(ctx.pending.entries).toEqual([
      { action: 'create', path: 'assets/music/八度形状.webp', content: 'QUJD', contentEncoding: 'base64', auxiliary: true, auxiliaryKind: 'asset', assetFor: 'fretboard' },
    ]);
    expect(figureEvents(ctx)).toEqual([
      { slug: 'fretboard', caption: '八度形状', style: 'diagram', why: '需要同时看到 八度形状', items: ['八度形状 的第一条。'], outcome: 'passed', generations: 1 },
    ]);
  });

  it('全部不合格：图位退化成文字说明，没有资产，事件带原因与问题', async () => {
    const ctx = ctxStub();
    const generate = vi.fn(async (): Promise<CheckedFigureResult> => ({ ok: false, reason: 'check-failed', problems: ['1. x — 画错了'], generations: 3 }));
    const out = await resolveFigureSlotsForPage({ slug: 'p', draft: page(slot('时间轴')), ctx, generate });
    expect(out).toContain('> [!diagram] 📊\n> 时间轴 的读图要点。');
    expect(ctx.pending.entries).toEqual([]);
    expect(figureEvents(ctx)).toEqual([
      { slug: 'p', caption: '时间轴', style: 'diagram', why: '需要同时看到 时间轴', items: ['时间轴 的第一条。'], outcome: 'degraded', reason: 'check-failed', problems: ['1. x — 画错了'], generations: 3 },
    ]);
  });

  it('逐次的核查未通过也记事件（由公共能力的 onEvent 转发）', async () => {
    const ctx = ctxStub();
    const generate = vi.fn(async (input: CheckedFigureInput) => {
      input.onEvent?.({ phase: 'check-failed', generation: 1, problems: ['少了一个点'] });
      return pass(input, 2);
    });
    await resolveFigureSlotsForPage({ slug: 'p', draft: page(slot('A')), ctx, generate });
    expect(figureEvents(ctx).map((e) => [e.outcome, e.generation ?? e.generations])).toEqual([['check-failed', 1], ['passed', 2]]);
  });

  it('残缺图位不送去生成，直接退化', async () => {
    const ctx = ctxStub();
    const generate = vi.fn();
    const broken = ['```figure', 'why: 没有图注', '---', '- 只有条目', '```'].join('\n');
    const out = await resolveFigureSlotsForPage({ slug: 'p', draft: page(broken), ctx, generate });
    expect(generate).not.toHaveBeenCalled();
    expect(out).not.toContain('只有条目');
    expect(figureEvents(ctx)[0]).toMatchObject({ outcome: 'degraded', reason: 'malformed', problems: ['missing-caption'] });
  });

  it(`每页至多 ${FIGURE_SLOTS_PER_PAGE} 张：超出的图位按出现顺序直接退化，不生成`, async () => {
    const ctx = ctxStub();
    const generate = vi.fn(async (input: CheckedFigureInput) => pass(input));
    const draft = page(...Array.from({ length: 12 }, (_, i) => slot(`图${i + 1}`)));
    const out = await resolveFigureSlotsForPage({ slug: 'p', draft, ctx, generate });
    expect(generate).toHaveBeenCalledTimes(10);
    expect(generate.mock.calls.map(([input]) => input.caption).sort()).toEqual(Array.from({ length: 10 }, (_, i) => `图${i + 1}`).sort());
    expect(out).toContain('> [!diagram] 📊\n> 图11 的读图要点。');
    expect(figureEvents(ctx).filter((e) => e.reason === 'page-limit').map((e) => e.caption)).toEqual(['图11', '图12']);
  });

  it('正文里已有的位图计入每页上限', async () => {
    const ctx = ctxStub();
    const generate = vi.fn(async (input: CheckedFigureInput) => pass(input));
    const existing = Array.from({ length: 9 }, (_, i) => `> [!diagram] 📊 旧图\n> ![旧图](/api/assets/music/old-${i}.png)`);
    const out = await resolveFigureSlotsForPage({ slug: 'p', draft: page(...existing, slot('新图1'), slot('新图2')), ctx, generate });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(out).toContain('![新图1](/api/assets/music/新图1.webp)');
    expect(out).toContain('> [!diagram] 📊\n> 新图2 的读图要点。');
  });

  it('同一页并行不超过 3', async () => {
    const ctx = ctxStub();
    let inFlight = 0; let peak = 0;
    const generate = vi.fn(async (input: CheckedFigureInput) => {
      inFlight += 1; peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return pass(input);
    });
    await resolveFigureSlotsForPage({ slug: 'p', draft: page(...Array.from({ length: 7 }, (_, i) => slot(`图${i}`))), ctx, generate });
    expect(peak).toBe(3);
  });

  it('单个图位意外抛错：只退化它自己，其余照常', async () => {
    const ctx = ctxStub();
    const generate = vi.fn(async (input: CheckedFigureInput) => {
      if (input.caption === '坏') throw new Error('sharp exploded');
      return pass(input);
    });
    const out = await resolveFigureSlotsForPage({ slug: 'p', draft: page(slot('好'), slot('坏')), ctx, generate });
    expect(out).toContain('![好](/api/assets/music/好.webp)');
    expect(out).toContain('> [!diagram] 📊\n> 坏 的读图要点。');
    expect(figureEvents(ctx).find((e) => e.caption === '坏')).toMatchObject({ outcome: 'degraded', reason: 'error', problems: ['sharp exploded'] });
  });

  it('任务已取消：抛 AgentCancelled，不生图', async () => {
    const ctx = { ...ctxStub(), cancelled: () => true } as AgentContext;
    const generate = vi.fn();
    await expect(resolveFigureSlotsForPage({ slug: 'p', draft: page(slot('A')), ctx, generate })).rejects.toBeInstanceOf(AgentCancelled);
    expect(generate).not.toHaveBeenCalled();
  });

  it('生图期间取消，等待在途图片返回，不再调度新图、暂存资产或写检查点', async () => {
    const put = vi.fn();
    const ctx = ctxStub({ putFigurePage: put });
    let release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    let finished = false;
    const generate = vi.fn(async (input: CheckedFigureInput) => {
      if (input.caption === 'A') await slow;
      return pass(input);
    });
    const result = resolveFigureSlotsForPage({
      slug: 'p', draft: page(slot('A'), slot('B'), slot('C'), slot('D')), ctx, generate,
    }).finally(() => { finished = true; });
    ctx.cancelled = () => true;
    await new Promise(resolve => setImmediate(resolve));
    expect(finished).toBe(false);
    release();
    await expect(result).rejects.toBeInstanceOf(AgentCancelled);
    expect(generate).toHaveBeenCalledTimes(3);
    expect(ctx.pending.entries).toEqual([]);
    expect(put).not.toHaveBeenCalled();
  });

  describe('检查点', () => {
    function memoryCheckpoint() {
      const store = new Map<string, FigurePageCheckpoint>();
      return {
        store,
        api: {
          getFigurePage: (slug: string) => store.get(slug),
          putFigurePage: (slug: string, data: FigurePageCheckpoint) => { store.set(slug, data); },
        },
      };
    }

    it.each(['最后一次生图', '最后一次图片核查'] as const)('%s被同批停派打断时，不缓存文字降级，续传仍填图', async (stage) => {
      const { store, api } = memoryCheckpoint();
      const ctx = ctxStub(api);
      const draft = page(slot('A'));
      const failure = new Error('SQLITE_BUSY');
      let stopped = false;
      ctx.assertCanDispatch = () => { if (stopped) throw failure; };
      let generations = 0;
      let checks = 0;
      const generate = (input: CheckedFigureInput) => generateCheckedFigure(input, {
        isCheckConfigured: () => true,
        generate: async ({ assertCanDispatch }) => {
          generations += 1;
          if (stage === '最后一次生图') {
            stopped = generations === 3;
            assertCanDispatch?.();
            throw new Error('生图请求失败');
          }
          return { bytes: new Uint8Array([1]) };
        },
        check: async ({ assertCanDispatch }) => {
          stopped = ++checks === 6;
          assertCanDispatch?.();
          throw new Error('图片核查请求失败');
        },
        toCheckImage: async data => ({ data, mediaType: 'image/jpeg' }),
        toStoredImage: async data => data,
      });

      await expect(resolveFigureSlotsForPage({ slug: 'p', draft, ctx, generate })).rejects.toBe(failure);
      expect(generations).toBe(3);
      expect(checks).toBe(stage === '最后一次生图' ? 0 : 6);
      expect(figureEvents(ctx).some(event => event.outcome === 'degraded')).toBe(false);
      expect(store.has('p')).toBe(false);

      const retry = vi.fn(async (input: CheckedFigureInput) => pass(input));
      await resolveFigureSlotsForPage({ slug: 'p', draft, ctx: ctxStub(api), generate: retry });
      expect(retry).toHaveBeenCalledOnce();
      expect(store.get('p')?.attachments).toHaveLength(1);
    });

    it.each([true, false])('已完成的结果仍可续用（同批停派前已发出的核查成功 = %s）', async (success) => {
      const { store, api } = memoryCheckpoint();
      const ctx = ctxStub(api);
      const draft = page(slot('A'));
      let stopped = false;
      ctx.assertCanDispatch = () => { if (stopped) throw new Error('SQLITE_BUSY'); };
      const generate = vi.fn((input: CheckedFigureInput) => generateCheckedFigure(input, {
        isCheckConfigured: () => true,
        generate: async () => ({ bytes: new Uint8Array([1]) }),
        check: async () => {
          if (!success) throw new Error('普通核查失败');
          stopped = true;
          return { ok: true, problems: [] };
        },
        toCheckImage: async data => ({ data, mediaType: 'image/jpeg' }),
        toStoredImage: async data => data,
      }));

      const out = await resolveFigureSlotsForPage({ slug: 'p', draft, ctx, generate });
      expect(out).toContain(success ? '![A](/api/assets/music/' : 'A 的读图要点。');
      expect(store.get('p')?.attachments).toHaveLength(success ? 1 : 0);
      expect(await resolveFigureSlotsForPage({ slug: 'p', draft, ctx: ctxStub(api), generate })).toBe(out);
      expect(generate).toHaveBeenCalledOnce();
    });

    it('填完即落盘（含图片附件）；同一份正文续传时不再生图，并恢复暂存的资产', async () => {
      const { store, api } = memoryCheckpoint();
      const draft = page(slot('A'));
      const generate = vi.fn(async (input: CheckedFigureInput) => pass(input));

      const first = await resolveFigureSlotsForPage({ slug: 'p', draft, ctx: ctxStub(api), generate });
      expect(store.get('p')?.content).toBe(first);
      expect(store.get('p')?.attachments).toHaveLength(1);

      const ctx2 = ctxStub(api);
      const second = await resolveFigureSlotsForPage({ slug: 'p', draft, ctx: ctx2, generate });
      expect(second).toBe(first);
      expect(generate).toHaveBeenCalledTimes(1);
      expect(ctx2.pending.entries.map((e) => e.path)).toEqual(['assets/music/A.webp']);
    });

    it('仅恢复旧图引用的续传仍复用本次已经生成的图片，不接纳别的初稿', async () => {
      const { store, api } = memoryCheckpoint();
      const draft = page(slot('A'), '> [/api/assets/music/old.webp]');
      const fixed = draft.replace('[/api/assets/music/old.webp]', '![旧图](/api/assets/music/old.webp)');
      const generate = vi.fn(async (input: CheckedFigureInput) => pass(input));
      const first = await resolveFigureSlotsForPage({ slug: 'p', draft, ctx: ctxStub(api), generate });
      const saved = store.get('p');
      repairFigureCheckpoint(ctxStub(api), 'p', draft + '其他改动', fixed);
      expect(store.get('p')).toBe(saved);
      repairFigureCheckpoint(ctxStub(api), 'p', draft, fixed);
      const resumed = ctxStub(api);
      const content = await resolveFigureSlotsForPage({ slug: 'p', draft: fixed, ctx: resumed, generate });
      expect(content).toBe(first.replace('[/api/assets/music/old.webp]', '![旧图](/api/assets/music/old.webp)'));
      expect(resumed.pending.entries.map(e => e.path)).toEqual(['assets/music/A.webp']);
      expect(generate).toHaveBeenCalledOnce();
    });

    it.each([9, 10])('修回 %i 张旧图后按图位顺序保留额度内的附件，超出部分只留文字', async n => {
      const { store, api } = memoryCheckpoint();
      const existing = Array.from({ length: n }, (_, i) => '![旧图](/api/assets/music/old-' + i + '.png)');
      const fixed = page(...existing, slot('A'), slot('B'));
      const draft = fixed.replace(existing[0], '[/api/assets/music/old-0.png]')
        .replace(existing[1], '[/api/assets/music/old-1.png]');
      const generate = vi.fn(async (input: CheckedFigureInput) => pass(input));
      await resolveFigureSlotsForPage({ slug: 'p', draft, ctx: ctxStub(api), generate });
      const cached = store.get('p')!;
      expect(cached.attachments).toHaveLength(2);
      cached.attachments.reverse();
      const ctx = ctxStub(api);
      repairFigureCheckpoint(ctx, 'p', draft, fixed);
      const output = await resolveFigureSlotsForPage({ slug: 'p', draft: fixed, ctx, generate });
      expect(generate).toHaveBeenCalledTimes(2);
      expect(countRasterImages(output)).toBe(FIGURE_SLOTS_PER_PAGE);
      for (const image of existing) expect(output).toContain(image);
      expect(output).toContain('> B 的读图要点。');
      expect(output).toBe(await resolveFigureSlotsForPage({
        slug: 'p', draft: fixed, ctx: ctxStub(), generate: async input => pass(input),
      }));
      const paths = n === 9 ? ['assets/music/A.webp'] : [];
      expect(ctx.pending.entries.map(e => e.path)).toEqual(paths);
      expect(store.get('p')?.attachments.map(e => e.path)).toEqual(paths);
      expect(figureEvents(ctx).filter(e => e.reason === 'page-limit').map(e => e.caption)).toEqual(n === 9 ? ['B'] : ['A', 'B']);
      expect(await resolveFigureSlotsForPage({ slug: 'p', draft: fixed, ctx: ctxStub(api), generate })).toBe(output);
      expect(generate).toHaveBeenCalledTimes(2);
    });

    it.each([true, false])('上游修复后失败的首图仍占名额，重名的次图不能挤进来（旧格式 %s）', async legacy => {
      const { store, api } = memoryCheckpoint();
      const old = Array.from({ length: 9 }, (_, i) => '![旧图](/api/assets/music/' + i + '.png)');
      const fixed = page(...old, slot('同名'), slot('同名').replace('的读图要点', '的另一份说明'));
      const draft = fixed.replace(old[0], '[/api/assets/music/0.png]');
      const generate = vi.fn(async (input: CheckedFigureInput) => pass(input)).mockRejectedValueOnce(new Error('failed'));
      await resolveFigureSlotsForPage({ slug: 'p', draft, ctx: ctxStub(api), generate });
      expect(store.get('p')?.attachments).toHaveLength(1);
      const cached = store.get('p')!;
      if (legacy) {
        cached.content = cached.content.replace('📊\n> 同名 的读图要点。', '📊 同名\n> 同名 的读图要点。');
        expect(cached.content).toContain('📊 同名\n> 同名 的读图要点。');
      }
      const ctx = ctxStub(api);
      repairFigureCheckpoint(ctx, 'p', draft, fixed);
      const out = await resolveFigureSlotsForPage({ slug: 'p', draft: fixed, ctx, generate });
      expect(out).toBe(page(...old, '> [!diagram] 📊\n> 同名 的读图要点。', '> [!diagram] 📊\n> 同名 的另一份说明。'));
      expect(ctx.pending.entries).toHaveLength(0);
      expect(generate).toHaveBeenCalledTimes(2);
    });

    it('额度修复在断点写入间中断后可重入，仍被链接引用的附件保留', async () => {
      const { store, api } = memoryCheckpoint();
      const old = Array.from({ length: 10 }, (_, i) => '![旧图](/api/assets/music/' + i + '.png)');
      const fixed = page(...old, slot('A'));
      const draft = fixed.replace(old[0], '[/api/assets/music/0.png]');
      const generate = vi.fn(async (input: CheckedFigureInput) => pass(input));
      const filled = await resolveFigureSlotsForPage({ slug: 'p', draft, ctx: ctxStub(api), generate });
      const cached = store.get('p')!;
      const entry = { action: 'update' as const, path: 'wiki/music/p.md', attachments: cached.attachments };
      const link = '[下载](/api/assets/music/A.webp)';
      const verified = { ...entry, content: filled + link };
      const enriched = { ...entry, content: filled.replaceAll('\n', '\r\n') };
      const putVerifierPage = vi.fn((_, value) => Object.assign(verified, value));
      const putEnricherPage = vi.fn((_, value) => Object.assign(enriched, value))
        .mockImplementationOnce(() => { throw new Error('interrupted'); });
      const ctx = ctxStub({ ...api, getVerifierPage: () => verified, putVerifierPage, getEnricherPage: () => enriched, putEnricherPage });
      expect(() => repairFigureCheckpoint(ctx, 'p', draft, fixed)).toThrow('interrupted');
      expect(store.get('p')).toBe(cached);
      repairFigureCheckpoint(ctx, 'p', draft, fixed);
      expect(putVerifierPage).toHaveBeenCalledOnce();
      expect(verified.content).toContain('> A 的读图要点。');
      expect(verified.content).toContain(link);
      expect(verified.attachments).toEqual(cached.attachments);
      expect(enriched.content).toContain('> [!diagram] 📊\r\n> A 的读图要点。');
      expect(enriched.attachments).toEqual([]);
      expect(store.get('p')?.attachments).toEqual([]);
      await resolveFigureSlotsForPage({ slug: 'p', draft: fixed, ctx, generate });
      expect(generate).toHaveBeenCalledOnce();
    });

    it.each(['更正后的图注', '不同页面', '代码示例', '附件已改'])('修复超额图位不改变下游的%s', async kind => {
      const { store, api } = memoryCheckpoint();
      const old = Array.from({ length: 10 }, (_, i) => '![旧图](/api/assets/music/' + i + '.png)');
      const fixed = page(...old, slot('A'));
      const draft = fixed.replace(old[0], '[/api/assets/music/0.png]');
      const filled = await resolveFigureSlotsForPage({ slug: 'p', draft, ctx: ctxStub(api), generate: async input => pass(input) });
      const { attachments } = store.get('p')!;
      const stage = {
        action: 'update' as const, path: 'wiki/music/' + (kind === '不同页面' ? 'other' : 'p') + '.md',
        content: kind === '更正后的图注' ? filled.replace('![A]', '![A（修订说明）]')
          : kind === '代码示例' ? '~~~md\n' + filled + '\n~~~' : filled,
        attachments: kind === '附件已改' ? [{ ...attachments[0], content: 'YWJj' }] : attachments,
      };
      const putEnricherPage = vi.fn();
      repairFigureCheckpoint(ctxStub({ ...api, getEnricherPage: () => stage, putEnricherPage }), 'p', draft, fixed);
      expect(putEnricherPage).not.toHaveBeenCalled();
    });

    it('上游正文变了：检查点作废，重新生图', async () => {
      const { api } = memoryCheckpoint();
      const generate = vi.fn(async (input: CheckedFigureInput) => pass(input));
      await resolveFigureSlotsForPage({ slug: 'p', draft: page(slot('A')), ctx: ctxStub(api), generate });
      await resolveFigureSlotsForPage({ slug: 'p', draft: page(slot('A'), '多了一段。'), ctx: ctxStub(api), generate });
      expect(generate).toHaveBeenCalledTimes(2);
    });
  });
});

it('整页填图落到检查点后才发布可读通知', async () => {
  const putFigurePage = vi.fn();
  const ctx = ctxStub({ putFigurePage });
  ctx.job = { type: 'ingest' } as AgentContext['job'];
  await resolveFigureSlotsForPage({
    slug: 'fretboard',
    draft: page(slot('abc')),
    ctx,
    generate: async (input) => pass(input),
  });
  expect(ctx.emit).toHaveBeenLastCalledWith('ingest:saved', expect.any(String), {
    slug: 'fretboard',
    stage: 'figure-page',
  });
  expect(putFigurePage.mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(ctx.emit).mock.invocationCallOrder.at(-1)!,
  );
});
