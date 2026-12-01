import { describe, expect, it, vi } from 'vitest';

const repoMocks = vi.hoisted(() => ({
  getAllPages: vi.fn(() => [
    { slug: 'b', title: 'B', summary: 'sb', tags: ['x'], updatedAt: '2026-01-01' },
    { slug: 'm', title: 'Meta', summary: '', tags: ['meta'], updatedAt: '2026-01-01' },
  ]),
  isMetaPage: vi.fn((p: { tags?: string[] }) => (p.tags ?? []).includes('meta')),
}));
const figureMocks = vi.hoisted(() => ({
  generateCheckedFigure: vi.fn(),
  createCheckedFigureDeps: vi.fn(() => ({})),
  createFigureAttemptBudget: vi.fn(() => ({ tryConsume: () => true, used: 0, limit: 30 })),
}));
vi.mock('../../../db/repos/pages-repo', () => repoMocks);
vi.mock('../builtin/checked-figure', () => figureMocks);

const PASSED = {
  ok: true,
  output: { type: 'image', path: 'assets/general/id.webp', url: '/api/assets/general/id.webp', alt: '坐标变换示意图' },
  asset: { path: 'assets/general/id.webp', content: 'aW1hZ2U=', mediaType: 'image/webp' },
  generations: 1,
};
const FIGURE = { caption: '坐标变换示意图', items: ['一个直角坐标系。', '一个向量从原点指向 (2, 1)。'] };

import { agentToolContext } from '../tool-context';
import type { AgentContext } from '../../types';

function fakeAgent(): AgentContext {
  return {
    subject: { id: 's1', slug: 'general' },
    emit: vi.fn(),
    overlay: {
      readPage: vi.fn(async (_subjectSlug: string, slug: string) =>
        slug === 'b' ? { markdown: '---\ntitle: B Title\n---\nbody-b' } : null),
      search: vi.fn(async () => [{ slug: 'b', title: 'B', summary: 'sb', source: 'store' }]),
    },
    budget: { chargeTokens: vi.fn() },
    pending: { entries: [] },
  } as unknown as AgentContext;
}

describe('agentToolContext', () => {
  it('readPage 经 overlay 读取并从 frontmatter 解析 title', async () => {
    const ctx = agentToolContext(fakeAgent());
    expect(await ctx.readPage('b')).toEqual({ title: 'B Title', markdown: '---\ntitle: B Title\n---\nbody-b' });
    expect(await ctx.readPage('missing')).toBeNull();
  });

  it('search 经 overlay.search，裁剪到 {slug,title,summary}', async () => {
    const ctx = agentToolContext(fakeAgent());
    expect(await ctx.search('q', 5)).toEqual([{ slug: 'b', title: 'B', summary: 'sb' }]);
  });

  it('listPages 排除 meta 页', async () => {
    const ctx = agentToolContext(fakeAgent());
    const result = await ctx.listPages();
    expect(result.pages.map((p) => p.slug)).toEqual(['b']);
    expect(result.nextCursor).toBeNull();
  });

  it('不暴露原 AgentContext 逃生舱；onAccess 不设置', () => {
    const ctx = agentToolContext(fakeAgent());
    expect('agent' in ctx).toBe(false);
    expect(ctx.onAccess).toBeUndefined();
  });

  it('用运行时 Unicode slug 绑定图片资产，不让模型提供页面身份；走核查过的公共能力', async () => {
    figureMocks.generateCheckedFigure.mockReset().mockResolvedValue(PASSED);
    const agent = fakeAgent();
    const ctx = agentToolContext(agent, '3d图形学基础');

    await expect(ctx.generateImage?.({ ...FIGURE, style: 'diagram', aspectRatio: '16:9' }))
      .resolves.toEqual({ type: 'image', path: 'assets/general/id.webp', url: '/api/assets/general/id.webp', alt: '坐标变换示意图' });
    expect(figureMocks.generateCheckedFigure.mock.calls[0][0]).toMatchObject({
      caption: '坐标变换示意图', items: FIGURE.items, style: 'diagram', aspectRatio: '16:9', subjectSlug: 'general',
    });
    expect(agent.pending.entries).toContainEqual({
      action: 'create', path: 'assets/general/id.webp', content: 'aW1hZ2U=', contentEncoding: 'base64',
      auxiliary: true, auxiliaryKind: 'asset', assetFor: '3d图形学基础',
    });
    const events = vi.mocked(agent.emit).mock.calls.filter(([type]) => type === 'ingest:figure');
    expect(events.at(-1)?.[2]).toMatchObject({ outcome: 'passed', items: FIGURE.items });
  });

  it('核查不通过：返回失败结果（不抛错），不暂存资产，事件带上原因', async () => {
    figureMocks.generateCheckedFigure.mockReset().mockResolvedValue({ ok: false, reason: 'check-failed', problems: ['1. x — 画错了'], generations: 3 });
    const agent = fakeAgent();
    const ctx = agentToolContext(agent, 'p');
    await expect(ctx.generateImage?.(FIGURE)).resolves.toEqual({ type: 'failed', reason: 'check-failed', problems: ['1. x — 画错了'] });
    expect(agent.pending.entries).toEqual([]);
    const events = vi.mocked(agent.emit).mock.calls.filter(([type]) => type === 'ingest:figure');
    expect(events.at(-1)?.[2]).toMatchObject({ slug: 'p', source: 'enricher-tool', caption: '坐标变换示意图', items: FIGURE.items, outcome: 'degraded', reason: 'check-failed' });
  });

  it('生图与核查的用量都计入任务 token 预算（评审 I-2）', async () => {
    figureMocks.createCheckedFigureDeps.mockClear();
    const agent = fakeAgent();
    agentToolContext(agent, 'p');
    const opts = (figureMocks.createCheckedFigureDeps.mock.calls as unknown as Array<[{
      onImageUsage: (u: object) => void; onCheckUsage: (u: object) => void;
    }]>).at(-1)![0];
    opts.onImageUsage({ inputTokens: 10, outputTokens: 5 });
    opts.onCheckUsage({ inputTokens: 1600, outputTokens: 300 });
    expect(vi.mocked(agent.budget.chargeTokens).mock.calls).toEqual([[15], [1900]]);
  });

  it('共用任务级的生图额度', async () => {
    figureMocks.generateCheckedFigure.mockReset().mockResolvedValue(PASSED);
    const agent = fakeAgent();
    const budget = { tryConsume: () => true, used: 0, limit: 30 };
    (agent as { figureBudget?: unknown }).figureBudget = budget;
    await agentToolContext(agent, 'p').generateImage?.(FIGURE);
    expect(figureMocks.generateCheckedFigure.mock.calls[0][0].budget).toBe(budget);
  });

  it('每页至多调用 10 次：第 11 次直接返回失败，不生图', async () => {
    figureMocks.generateCheckedFigure.mockReset().mockResolvedValue({ ok: false, reason: 'check-failed', problems: [], generations: 3 });
    const ctx = agentToolContext(fakeAgent(), 'p');
    for (let i = 0; i < 10; i += 1) await ctx.generateImage?.(FIGURE);
    await expect(ctx.generateImage?.(FIGURE)).resolves.toMatchObject({ type: 'failed', reason: 'page-call-limit' });
    expect(figureMocks.generateCheckedFigure).toHaveBeenCalledTimes(10);
  });

  it('页面位图总数不超过 10：正文已有的位图计入', async () => {
    figureMocks.generateCheckedFigure.mockReset().mockResolvedValue(PASSED);
    const ctx = agentToolContext(fakeAgent(), 'p', { existingRasterCount: 9 });
    await expect(ctx.generateImage?.(FIGURE)).resolves.toMatchObject({ type: 'image' });
    await expect(ctx.generateImage?.(FIGURE)).resolves.toMatchObject({ type: 'failed', reason: 'page-image-limit' });
    expect(figureMocks.generateCheckedFigure).toHaveBeenCalledTimes(1);
  });

  it('没有当前页面身份时不注入图片能力', () => {
    expect(agentToolContext(fakeAgent()).generateImage).toBeUndefined();
  });
});
