import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (job: unknown, emit: unknown) => Promise<unknown>>();
vi.mock('../../jobs/worker', () => ({
  registerHandler: (type: string, h: (job: unknown, emit: unknown) => Promise<unknown>) => {
    handlers.set(type, h);
  },
}));

vi.mock('../../db/repos/subjects-repo', () => ({
  getById: (id: string) => (id === 's1' ? { id: 's1', slug: 'general', name: 'G' } : null),
}));

const mockGetCard = vi.hoisted(() => vi.fn());
const mockAppendImage = vi.hoisted(() => vi.fn((..._a: unknown[]) => 'asset-1'));
const mockUpdateContent = vi.hoisted(() => vi.fn());
vi.mock('../../db/repos/explain-cards-repo', () => ({
  getCard: (...a: unknown[]) => mockGetCard(...a),
  appendImage: (...a: unknown[]) => mockAppendImage(...a),
  updateContent: (...a: unknown[]) => mockUpdateContent(...a),
}));

const mockGenerate = vi.hoisted(() => vi.fn());
vi.mock('../../agents/tools/builtin/image-generate', () => ({
  generateImageAsset: (...a: unknown[]) => mockGenerate(...a),
}));

function makeJob(params: object) {
  return {
    id: 'j1', type: 'card-image', status: 'running', subjectId: 's1',
    paramsJson: JSON.stringify(params), resultJson: null,
    createdAt: '', startedAt: null, completedAt: null,
    leaseExpiresAt: null, heartbeatAt: null, attemptCount: 0,
  };
}

describe('card-image-service', () => {
  beforeEach(async () => {
    await import('../card-image-service');
    mockGetCard.mockReset();
    mockAppendImage.mockClear();
    mockUpdateContent.mockReset();
    mockGenerate.mockReset().mockResolvedValue({
      output: { alt: 'TBN basis' },
      asset: { path: 'x.png', content: 'aGVsbG8=', mediaType: 'image/png' },
    });
  });

  it('生图 → asset 落库 → 卡片正文追加图片引用', async () => {
    mockGetCard.mockReturnValue({ id: 'card-1', status: 'ready', contentMd: '解释正文。', subjectId: 's1' });
    const result = await handlers.get('card-image')!(makeJob({ cardId: 'card-1', prompt: 'TBN basis', subjectId: 's1' }), vi.fn());

    expect(mockAppendImage).toHaveBeenCalledWith('card-1', { mediaType: 'image/png', dataBase64: 'aGVsbG8=' });
    expect(mockUpdateContent).toHaveBeenCalledWith(
      'card-1',
      expect.stringContaining('![TBN basis](/api/card-assets/asset-1)'),
    );
    expect(result).toMatchObject({ assetId: 'asset-1' });
  });

  it('卡片已删（含并入正文后删除）时安全跳过，不生图', async () => {
    mockGetCard.mockReturnValue(null);
    const r1 = await handlers.get('card-image')!(makeJob({ cardId: 'gone', prompt: 'x', subjectId: 's1' }), vi.fn());
    expect(r1).toMatchObject({ skipped: true });
    expect(mockGenerate).not.toHaveBeenCalled();
  });

  it('生图期间卡片被删（并入正文）：不落孤儿资产，job 不判失败', async () => {
    mockGetCard
      .mockReturnValueOnce({ id: 'c', status: 'ready', contentMd: 'x', subjectId: 's1' })
      .mockReturnValue(null);
    const r = await handlers.get('card-image')!(makeJob({ cardId: 'c', prompt: 'x', subjectId: 's1' }), vi.fn());
    expect(r).toMatchObject({ skipped: true });
    expect(mockAppendImage).not.toHaveBeenCalled();
    expect(mockUpdateContent).not.toHaveBeenCalled();
  });
});
