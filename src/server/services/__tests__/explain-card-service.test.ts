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

const mockRetry = vi.hoisted(() => vi.fn());
const mockCreateCard = vi.hoisted(() => vi.fn());
const mockSettleGeneration = vi.hoisted(() => vi.fn());
const mockSetStatus = vi.hoisted(() => vi.fn());
const mockGetCard = vi.hoisted(() => vi.fn());
const mockListAssets = vi.hoisted(() => vi.fn(() => [] as Array<{ id: string; mediaType: string; dataBase64: string }>));
const mockDeleteCard = vi.hoisted(() => vi.fn());
vi.mock('../../db/repos/explain-cards-repo', () => ({
  retryFailedCard: (...a:unknown[]) => mockRetry(...a),
  createCard: (...a: unknown[]) => mockCreateCard(...a),
  settleGeneration: (...a: unknown[]) => mockSettleGeneration(...a),
  setStatus: (...a: unknown[]) => mockSetStatus(...a),
  getCard: (...a: unknown[]) => mockGetCard(...a),
  listAssets: (...a: unknown[]) => mockListAssets(...(a as [])),
  deleteMergedCard: (...a: unknown[]) => mockDeleteCard(...a),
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

import { prepareExplainCard, finalizeExplainCard, mergeExplainCardIntoPage } from '../explain-card-service';

const subject = { id: 's1', slug: 'general', name: 'G' } as Subject;
const selection = {
  quote: 'TBN 基',
  section: '章节一',
  blockStart: PAGE_BODY.indexOf('切线空间'),
  blockEnd: PAGE_BODY.indexOf('。', PAGE_BODY.indexOf('切线空间')) + 1,
};

beforeEach(() => {
  mockCreateCard.mockReset().mockImplementation((input: object) => ({ id: 'card-1', status: 'generating', ...input }));
  mockSettleGeneration.mockReset().mockReturnValue({ pageSlug: 'tangent-space' });
  mockSetStatus.mockReset();
  mockEnqueue.mockClear();
  mockRecordEvidence.mockReset();
  mockGetCard.mockReset();
  mockRetry.mockReset();
  mockUpdatePage.mockReset().mockResolvedValue({ updatedSlug: 'tangent-space', referencesUpdated: 0 });
  mockListAssets.mockReset().mockReturnValue([]);
  mockDeleteCard.mockReset().mockReturnValue(true);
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

  it('meta 页拒绝、缺页拒绝', () => {
    expect(() => prepareExplainCard(subject, 'index', selection)).toThrow(/protected|system/i);
    expect(() => prepareExplainCard(subject, 'missing', selection)).toThrow(/not found/i);
  });
});

describe('finalizeExplainCard', () => {
  it('剥例图标记 → 落卡 ready → 记 deep-explain-request 证据 → 入队 card-image', () => {
    const r = finalizeExplainCard({
      cardId: 'card-1', generation: 'g1',
      subjectId: 's1',
      pageSlug: 'tangent-space',
      section: '章节一',
      fullText: '深挖内容。\n\n<!--image: TBN basis-->',
    });
    expect(mockSettleGeneration).toHaveBeenCalledWith('card-1', 'g1', '深挖内容。');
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
    const r1 = finalizeExplainCard({ cardId: 'c', generation: 'g1', subjectId: 's1', pageSlug: 'p', section: null, fullText: '纯文字。' });
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(r1.imageQueued).toBe(false);

    mockEnqueue.mockImplementationOnce(() => { throw new Error('queue boom'); });
    const r2 = finalizeExplainCard({
      cardId: 'c2', generation: 'g2', subjectId: 's1', pageSlug: 'p', section: null,
      fullText: 'x\n<!--image: y-->',
    });
    expect(mockSettleGeneration).toHaveBeenLastCalledWith('c2', 'g2', 'x');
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

  it('ready 卡片：锚点重定位 → 例图转存 vault → 插入块尾 → 删卡', async () => {
    mockGetCard.mockReturnValue(readyCard);
    mockListAssets.mockReturnValue([
      { id: 'asset-9', mediaType: 'image/png', dataBase64: 'QUJD' },
    ]);
    await mergeExplainCardIntoPage(subject, 'card-1', mockGetCard());

    expect(mockUpdatePage).toHaveBeenCalledTimes(1);
    const input = mockUpdatePage.mock.calls[0][1] as {
      slug: string;
      body: string;
      assets?: Array<{ filename: string; contentBase64: string }>;
    };
    expect(input.slug).toBe('tangent-space');
    expect(input.body).toContain(`${anchorBlock}\n\n深挖解释。`);
    expect(input.body).toContain('第二段解释。');
    expect(input.body).toContain('其他段落。'); // 锚点块之后的原文保留
    // DB 资产引用不进 vault 真源：改写为随同一 changeset 落地的 vault 资产 URL
    expect(input.body).not.toContain('/api/card-assets/');
    expect(input.body).toContain('![图](/api/assets/general/card-asset-9.png)');
    expect(input.assets).toEqual([{ filename: 'card-asset-9.png', contentBase64: 'QUJD' }]);
    // 并入即终态：卡片（连同 DB 例图资产）删除，不留第二份
    expect(mockDeleteCard).toHaveBeenCalledWith(expect.objectContaining({ id: 'card-1', contentMd: mockGetCard().contentMd }));
    expect(mockSetStatus).not.toHaveBeenCalled();
  });

  it('无例图的卡片：不带 assets，正文纯文本插入', async () => {
    mockGetCard.mockReturnValue({ ...readyCard, contentMd: '纯文本解释。' });
    await mergeExplainCardIntoPage(subject, 'card-1', mockGetCard());
    const input = mockUpdatePage.mock.calls[0][1] as { body: string; assets?: unknown[] };
    expect(input.body).toContain(`${anchorBlock}\n\n纯文本解释。`);
    expect(input.assets).toBeUndefined();
    expect(mockDeleteCard).toHaveBeenCalledWith(expect.objectContaining({ id: 'card-1', contentMd: mockGetCard().contentMd }));
  });

  it('写入失败时卡片原样存活（不删卡、不留半成品）', async () => {
    mockGetCard.mockReturnValue(readyCard);
    mockUpdatePage.mockRejectedValueOnce(new Error('Edit dropped too much content'));
    await expect(mergeExplainCardIntoPage(subject, 'card-1', mockGetCard())).rejects.toThrow(/dropped too much/);
    expect(mockDeleteCard).not.toHaveBeenCalled();
  });

  it('非 ready 态拒绝（generating/failed 或卡片不存在）', async () => {
    for (const status of ['generating', 'failed']) {
      mockGetCard.mockReturnValue({ ...readyCard, status });
      await expect(mergeExplainCardIntoPage(subject, 'card-1', mockGetCard())).rejects.toThrow(/not ready/i);
    }
    mockGetCard.mockReturnValue(null);
    await expect(mergeExplainCardIntoPage(subject, 'gone', readyCard)).rejects.toThrow(/not found/i);
    expect(mockUpdatePage).not.toHaveBeenCalled();
    expect(mockDeleteCard).not.toHaveBeenCalled();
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
    await mergeExplainCardIntoPage(subject, 'card-1', mockGetCard());
    const input = mockUpdatePage.mock.calls[0][1] as { body: string };
    expect(input.body).toContain('def f():\n\n\n    return 1'); // 代码块双空行不被折叠
    expect(input.body).toContain(`${anchorBlock}\n\n插入的解释。\n\n\`\`\`python`);
  });

  it('资产已不存在时剥引用，覆盖行内形态且不折叠卡片内代码块空行（评审 Minor-1/2）', async () => {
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
    await mergeExplainCardIntoPage(subject, 'card-1', mockGetCard());
    const input = mockUpdatePage.mock.calls[0][1] as { body: string };
    expect(input.body).not.toContain('/api/card-assets/');
    expect(input.body).toContain('解释开头  后文。'); // 行内引用剥除、周边文本保留
    expect(input.body).toContain('a();\n\n\nb();'); // 卡片代码块空行保留
  });

  it('并入内容里没有引用的例图不写进 vault（读者删掉了图片行）', async () => {
    mockGetCard.mockReturnValue({ ...readyCard, contentMd: '读者把图片行删掉了，只剩文字。' });
    mockListAssets.mockReturnValue([
      { id: 'asset-9', mediaType: 'image/png', dataBase64: 'QUJD' },
    ]);
    await mergeExplainCardIntoPage(subject, 'card-1', mockGetCard());
    const input = mockUpdatePage.mock.calls[0][1] as { assets?: unknown[] };
    expect(input.assets).toBeUndefined();
  });

  it('多张例图只转存被引用的那张', async () => {
    mockGetCard.mockReturnValue({
      ...readyCard,
      contentMd: '解释。\n\n![保留](/api/card-assets/asset-keep)',
    });
    mockListAssets.mockReturnValue([
      { id: 'asset-keep', mediaType: 'image/png', dataBase64: 'QUJD' },
      { id: 'asset-drop', mediaType: 'image/png', dataBase64: 'WFla' },
    ]);
    await mergeExplainCardIntoPage(subject, 'card-1', mockGetCard());
    const input = mockUpdatePage.mock.calls[0][1] as { assets?: Array<{ filename: string }> };
    expect(input.assets).toEqual([{ filename: 'card-asset-keep.png', contentBase64: 'QUJD' }]);
  });

  it('白名单外的 media type 不转存，按缺失资产剥引用', async () => {
    mockGetCard.mockReturnValue({
      ...readyCard,
      contentMd: '解释。\n\n![图](/api/card-assets/asset-svg)',
    });
    mockListAssets.mockReturnValue([
      { id: 'asset-svg', mediaType: 'image/svg+xml', dataBase64: 'PHN2Zz4=' },
    ]);
    await mergeExplainCardIntoPage(subject, 'card-1', mockGetCard());
    const input = mockUpdatePage.mock.calls[0][1] as { body: string; assets?: unknown[] };
    expect(input.body).not.toContain('card-assets');
    expect(input.body).not.toContain('svg');
    expect(input.assets).toBeUndefined();
  });

  it('锚点已失配（段落被删）→ 上抛，不写页面', async () => {
    mockGetCard.mockReturnValue({
      ...readyCard,
      anchor: { ...readyCard.anchor, start: 0, end: 10, markdown: '已不存在的段落。' },
    });
    await expect(mergeExplainCardIntoPage(subject, 'card-1', mockGetCard())).rejects.toThrow();
    expect(mockUpdatePage).not.toHaveBeenCalled();
  });
});

it('重试只从服务端卡片取原文，检查归属和现有锚点，再原位重新生成', () => {
  const base = prepareExplainCard(subject, 'tangent-space', selection).card;
  const failed = { ...base, status: 'failed' };
  mockGetCard.mockReturnValue(failed);
  mockCreateCard.mockClear();
  mockRetry.mockReturnValue(base);
  const retry = () => prepareExplainCard(subject, 'tangent-space', { retryCardId: base.id });
  const result = retry();
  expect(result.card.id).toBe(base.id);
  expect(result.anchorMarkdown).toContain('锚点段落');
  expect(mockRetry).toHaveBeenCalledWith(base.id, subject.id, 'tangent-space');
  expect(mockCreateCard).not.toHaveBeenCalled();
  expect(mockRecordEvidence).not.toHaveBeenCalled();
  mockRetry.mockClear();
  for (const diff of [
    { subjectId: 's2' },
    { pageSlug: 'other' },
    { status: 'ready' },
    { anchor: { ...base.anchor, markdown: '已删除的原文' } },
  ]) {
    mockGetCard.mockReturnValue({ ...failed, ...diff });
    expect(retry).toThrow();
  }
  expect(mockRetry).not.toHaveBeenCalled();
  mockGetCard.mockReturnValue(failed);
  mockRetry.mockReturnValue(null);
  expect(retry).toThrow();
});

it('旧生成晚到时不登记证据、不排例图、不报告生成成功', () => {
  mockSettleGeneration.mockReturnValueOnce(null);
  expect(() => finalizeExplainCard({
    cardId: 'c2', generation: 'old', subjectId: 's1', pageSlug: 'p', section: null,
    fullText: 'x\n<!--image: y-->',
  })).toThrow(/generation/i);
  expect(mockRecordEvidence).not.toHaveBeenCalled();
  expect(mockEnqueue).not.toHaveBeenCalled();
});

it('原始 Markdown 指纹变化后不对旧选区建立解释卡', () => {
  expect(() => prepareExplainCard(subject, 'tangent-space', { ...selection, sourceVersion: 'a'.repeat(64) })).toThrow(/changed/i);
  expect(mockCreateCard).not.toHaveBeenCalled();
});
