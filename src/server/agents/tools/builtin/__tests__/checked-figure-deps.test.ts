import { describe, it, expect, vi } from 'vitest';

/**
 * 生产依赖的用量回调（评审 I-2）：核查调用的 token 也要计入任务预算，
 * 否则一单最多约 60 次带图的视觉调用对 maxTokensPerJob 完全不可见。
 */
const mocks = vi.hoisted(() => ({
  generateStructuredOutput: vi.fn(),
  generateImageBytes: vi.fn(),
}));
vi.mock('@/server/llm/provider-registry', () => ({
  IMAGE_CHECK_TASK: 'ingest:image-check',
  isImageCheckConfigured: () => true,
  generateStructuredOutput: mocks.generateStructuredOutput,
}));
vi.mock('../image-generate', () => ({ generateImageBytes: mocks.generateImageBytes }));

import { createCheckedFigureDeps } from '../checked-figure';

describe('createCheckedFigureDeps', () => {
  it('核查调用的用量交给 onCheckUsage', async () => {
    mocks.generateStructuredOutput.mockImplementation(
      async (_t: unknown, _s: unknown, _sys: unknown, _u: unknown, _o: unknown, opts: { onUsage?: (u: unknown) => void }) => {
        opts.onUsage?.({ inputTokens: 1600, outputTokens: 300 });
        return { items: [{ index: 1, satisfied: true, note: '' }], extras: [], pass: true };
      },
    );
    const onCheckUsage = vi.fn();
    const deps = createCheckedFigureDeps({ onCheckUsage });
    const verdict = await deps.check({ items: ['a'], image: { data: new Uint8Array([1]), mediaType: 'image/jpeg' } });
    expect(verdict.ok).toBe(true);
    expect(onCheckUsage).toHaveBeenCalledWith({ inputTokens: 1600, outputTokens: 300 });
  });

  it('生图调用的用量交给 onImageUsage', async () => {
    mocks.generateImageBytes.mockImplementation(async (opts: { onUsage?: (u: unknown) => void }) => {
      opts.onUsage?.({ inputTokens: 10, outputTokens: 5 });
      return { bytes: new Uint8Array([1]), base64: 'AQ==', mediaType: 'image/png' };
    });
    const onImageUsage = vi.fn();
    await createCheckedFigureDeps({ onImageUsage }).generate({ buildPrompt: () => 'p', aspectRatio: '4:3' });
    expect(onImageUsage).toHaveBeenCalledWith({ inputTokens: 10, outputTokens: 5 });
  });
});
