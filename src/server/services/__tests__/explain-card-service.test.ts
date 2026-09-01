import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Subject } from '@/lib/contracts';

const PAGE_BODY = ['# 章节一', '', '切线空间由 TBN 基定义，这段是锚点段落。', '', '其他段落。'].join('\n');

vi.mock('../../db/repos/pages-repo', () => ({
  getPageBySlug: vi.fn((_subjectId: string, slug: string) => (slug === 'missing' ? null : { slug, title: 'T', summary: 'S' })),
  isMetaPage: vi.fn((p: { slug: string }) => p.slug === 'index'),
}));

vi.mock('../../wiki/wiki-store', () => ({
  readPageInSubject: vi.fn(() => ({ body: PAGE_BODY, frontmatter: { title: 'T' } })),
}));

const mockCreateCard = vi.hoisted(() => vi.fn());
const mockUpdateContent = vi.hoisted(() => vi.fn());
const mockSetStatus = vi.hoisted(() => vi.fn());
vi.mock('../../db/repos/explain-cards-repo', () => ({
  createCard: (...a: unknown[]) => mockCreateCard(...a),
  updateContent: (...a: unknown[]) => mockUpdateContent(...a),
  setStatus: (...a: unknown[]) => mockSetStatus(...a),
}));

const mockEnqueue = vi.hoisted(() => vi.fn((..._a: unknown[]) => ({ id: 'job-1' })));
vi.mock('../../jobs/queue', () => ({ enqueue: (...a: unknown[]) => mockEnqueue(...a) }));

const mockRecordEvidence = vi.hoisted(() => vi.fn());
vi.mock('../record-evidence', () => ({
  recordEvidenceBatch: (...a: unknown[]) => mockRecordEvidence(...a),
}));

vi.mock('../../profile/difficulty-io', () => ({
  buildPageDifficulties: vi.fn(() => [
    { concept: 'TBN 基', difficulty: 'high', explainForms: ['derivation'], note: null },
  ]),
}));

import { prepareExplainCard, finalizeExplainCard } from '../explain-card-service';

const subject = { id: 's1', slug: 'general', name: 'G' } as Subject;
const selection = {
  sourceKind: 'canonical' as const,
  quote: 'TBN 基',
  section: '章节一',
  blockStart: PAGE_BODY.indexOf('切线空间'),
  blockEnd: PAGE_BODY.indexOf('。', PAGE_BODY.indexOf('切线空间')) + 1,
};

beforeEach(() => {
  mockCreateCard.mockReset().mockImplementation((input: object) => ({ id: 'card-1', status: 'generating', ...input }));
  mockUpdateContent.mockReset();
  mockSetStatus.mockReset();
  mockEnqueue.mockClear();
  mockRecordEvidence.mockReset();
});

describe('prepareExplainCard', () => {
  it('canonical 选区 → 锚点规范化 → 建卡并返回难点条目', () => {
    const r = prepareExplainCard(subject, 'tangent-space', selection);
    expect(r.card.id).toBe('card-1');
    expect(mockCreateCard).toHaveBeenCalledWith(
      expect.objectContaining({ subjectId: 's1', pageSlug: 'tangent-space', quote: 'TBN 基' }),
    );
    const anchor = (mockCreateCard.mock.calls[0][0] as { anchor: { markdown: string } }).anchor;
    expect(anchor.markdown).toContain('锚点段落');
    expect(r.difficulties[0].concept).toBe('TBN 基');
    expect(r.anchorMarkdown).toContain('锚点段落');
  });

  it('reshape 选区拒绝', () => {
    expect(() => prepareExplainCard(subject, 'tangent-space', { ...selection, sourceKind: 'reshape' })).toThrow(
      /Original|canonical/i,
    );
  });

  it('meta 页拒绝、缺页拒绝', () => {
    expect(() => prepareExplainCard(subject, 'index', selection)).toThrow(/protected|system/i);
    expect(() => prepareExplainCard(subject, 'missing', selection)).toThrow(/not found/i);
  });
});

describe('finalizeExplainCard', () => {
  it('剥例图标记 → 落卡 ready → 记 deep-explain-request 证据 → 入队 card-image', () => {
    const r = finalizeExplainCard({
      cardId: 'card-1',
      subjectId: 's1',
      pageSlug: 'tangent-space',
      section: '章节一',
      fullText: '深挖内容。\n\n<!--image: TBN basis-->',
    });
    expect(mockUpdateContent).toHaveBeenCalledWith('card-1', '深挖内容。', 'ready');
    expect(mockRecordEvidence).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          userId: 'local',
          subjectId: 's1',
          slug: 'tangent-space',
          kind: 'deep-explain-request',
          anchor: '章节一',
        }),
      ]),
    );
    expect(mockEnqueue).toHaveBeenCalledWith(
      'card-image',
      expect.objectContaining({ cardId: 'card-1', prompt: 'TBN basis', subjectId: 's1' }),
      's1',
    );
    expect(r.imageQueued).toBe(true);
  });

  it('无标记不入队；入队失败不影响卡片落地（best-effort）', () => {
    const r1 = finalizeExplainCard({ cardId: 'c', subjectId: 's1', pageSlug: 'p', section: null, fullText: '纯文字。' });
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(r1.imageQueued).toBe(false);

    mockEnqueue.mockImplementationOnce(() => { throw new Error('queue boom'); });
    const r2 = finalizeExplainCard({
      cardId: 'c2', subjectId: 's1', pageSlug: 'p', section: null,
      fullText: 'x\n<!--image: y-->',
    });
    expect(mockUpdateContent).toHaveBeenLastCalledWith('c2', 'x', 'ready');
    expect(r2.imageQueued).toBe(false);
  });
});
