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
const mockGetCard = vi.hoisted(() => vi.fn());
vi.mock('../../db/repos/explain-cards-repo', () => ({
  createCard: (...a: unknown[]) => mockCreateCard(...a),
  updateContent: (...a: unknown[]) => mockUpdateContent(...a),
  setStatus: (...a: unknown[]) => mockSetStatus(...a),
  setCollapsed: (...a: unknown[]) => mockSetCollapsed(...a),
  getCard: (...a: unknown[]) => mockGetCard(...a),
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

const mockUpdatePage = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => ({ updatedSlug: 'tangent-space', referencesUpdated: 0 })));
vi.mock('../page-write', () => ({
  updatePageInSubject: (...a: unknown[]) => mockUpdatePage(...a),
}));

const mockSetCollapsed = vi.hoisted(() => vi.fn());

import { prepareExplainCard, finalizeExplainCard, mergeExplainCardIntoPage } from '../explain-card-service';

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
  mockGetCard.mockReset();
  mockUpdatePage.mockClear();
  mockSetCollapsed.mockReset();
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

describe('mergeExplainCardIntoPage', () => {
  const anchorBlock = '切线空间由 TBN 基定义，这段是锚点段落。';
  const anchorStart = PAGE_BODY.indexOf(anchorBlock);
  const readyCard = {
    id: 'card-1',
    subjectId: 's1',
    pageSlug: 'tangent-space',
    status: 'ready',
    contentMd: '深挖解释。\n\n![图](/api/card-assets/asset-9)\n\n第二段解释。',
    anchor: {
      start: anchorStart,
      end: anchorStart + anchorBlock.length,
      markdown: anchorBlock,
      prefix: '',
      suffix: '',
      quote: 'TBN 基',
      section: '章节一',
    },
  };

  it('ready 卡片：锚点重定位 → 剥例图引用后插入块尾 → merged + 收起', async () => {
    mockGetCard.mockReturnValue(readyCard);
    await mergeExplainCardIntoPage(subject, 'card-1');

    expect(mockUpdatePage).toHaveBeenCalledTimes(1);
    const input = mockUpdatePage.mock.calls[0][1] as { slug: string; body: string };
    expect(input.slug).toBe('tangent-space');
    expect(input.body).toContain(`${anchorBlock}\n\n深挖解释。`);
    expect(input.body).toContain('第二段解释。');
    expect(input.body).not.toContain('/api/card-assets/'); // DB 资产引用不进 vault 真源
    expect(input.body).toContain('其他段落。'); // 锚点块之后的原文保留
    expect(mockSetStatus).toHaveBeenCalledWith('card-1', 'merged');
    expect(mockSetCollapsed).toHaveBeenCalledWith('card-1', true);
  });

  it('非 ready 态拒绝（generating/merged/failed 或卡片不存在）', async () => {
    for (const status of ['generating', 'merged', 'failed']) {
      mockGetCard.mockReturnValue({ ...readyCard, status });
      await expect(mergeExplainCardIntoPage(subject, 'card-1')).rejects.toThrow(/not ready|already/i);
    }
    mockGetCard.mockReturnValue(null);
    await expect(mergeExplainCardIntoPage(subject, 'gone')).rejects.toThrow(/not found/i);
    expect(mockUpdatePage).not.toHaveBeenCalled();
  });

  it('并入不改写正文其他位置：code block 内连续空行原样保留（评审 I-1）', async () => {
    const { readPageInSubject } = await import('../../wiki/wiki-store');
    const codeBlockBody = [
      '第一段。',
      '',
      anchorBlock,
      '',
      '```python',
      'def f():',
      '',
      '',
      '    return 1',
      '```',
    ].join('\n');
    (readPageInSubject as ReturnType<typeof vi.fn>).mockReturnValueOnce({ body: codeBlockBody, frontmatter: { title: 'T' } });
    const start = codeBlockBody.indexOf(anchorBlock);
    mockGetCard.mockReturnValue({
      ...readyCard,
      contentMd: '插入的解释。',
      anchor: { ...readyCard.anchor, start, end: start + anchorBlock.length },
    });
    await mergeExplainCardIntoPage(subject, 'card-1');
    const input = mockUpdatePage.mock.calls[0][1] as { body: string };
    expect(input.body).toContain('def f():\n\n\n    return 1'); // 代码块双空行不被折叠
    expect(input.body).toContain(`${anchorBlock}\n\n插入的解释。\n\n\`\`\`python`);
  });

  it('剥例图引用覆盖行内形态且不折叠卡片内代码块空行（评审 Minor-1/2）', async () => {
    mockGetCard.mockReturnValue({
      ...readyCard,
      contentMd: [
        '解释开头 ![inline](/api/card-assets/a1) 后文。',
        '',
        '```js',
        'a();',
        '',
        '',
        'b();',
        '```',
        '',
        '![block](/api/card-assets/a2)',
      ].join('\n'),
    });
    await mergeExplainCardIntoPage(subject, 'card-1');
    const input = mockUpdatePage.mock.calls[0][1] as { body: string };
    expect(input.body).not.toContain('/api/card-assets/');
    expect(input.body).toContain('解释开头  后文。'); // 行内引用剥除、周边文本保留
    expect(input.body).toContain('a();\n\n\nb();'); // 卡片代码块空行保留
  });

  it('锚点已失配（段落被删）→ 上抛，不写页面', async () => {
    mockGetCard.mockReturnValue({
      ...readyCard,
      anchor: { ...readyCard.anchor, start: 0, end: 10, markdown: '已不存在的段落。' },
    });
    await expect(mergeExplainCardIntoPage(subject, 'card-1')).rejects.toThrow();
    expect(mockUpdatePage).not.toHaveBeenCalled();
  });
});
