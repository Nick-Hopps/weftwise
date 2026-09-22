import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  generateImage: vi.fn(),
  resolveTask: vi.fn(() => ({
    task: 'ingest:image', profileName: 'openai-image', provider: { provider: 'openai' }, model: 'gpt-image-2.5', timeoutMs: 480_000,
    providerOptions: { openai: { quality: 'medium' } } as { openai: Record<string, unknown> } | undefined,
  })),
  getImageModel: vi.fn(() => ({ modelId: 'gpt-image-2.5' })),
  recordUsage: vi.fn(),
}));
vi.mock('ai', () => ({ experimental_generateImage: mocks.generateImage }));
vi.mock('@/server/llm/task-router', () => ({ resolveTask: mocks.resolveTask }));
vi.mock('@/server/llm/provider-factory', () => ({ getImageModel: mocks.getImageModel }));
vi.mock('@/server/db/repos/usage-repo', () => ({ recordUsage: mocks.recordUsage }));

import type { ToolContext } from '../../tool-context';
import { generateImageAsset, imageGenerateTool } from '../image-generate';

function ctx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    subject: { id: 's1', slug: 'general' },
    readPage: vi.fn(async () => null),
    search: vi.fn(async () => []),
    listPages: vi.fn(async () => ({ pages: [], nextCursor: null })),
    ...overrides,
  } as ToolContext;
}

function imageResult(bytes: Uint8Array, mediaType = 'image/png', usage: Record<string, number> = {}) {
  const file = { mediaType, base64: Buffer.from(bytes).toString('base64'), uint8Array: bytes };
  return {
    image: file,
    images: [file],
    warnings: [],
    responses: [],
    providerMetadata: { openai: { images: [usage] } },
  };
}

describe('image.generate', () => {
  beforeEach(() => {
    mocks.generateImage.mockReset();
    mocks.recordUsage.mockReset();
  });

  it('接受图片生成输入，不再把 Mermaid 当作唯一输出类型', () => {
    expect(imageGenerateTool.inputSchema.safeParse({
      prompt: 'show the geometric intuition', alt: 'Geometric intuition',
    }).success).toBe(true);
    expect(imageGenerateTool.inputSchema.safeParse({
      pageSlug: 'linear-algebra', prompt: 'show the geometric intuition', alt: 'Geometric intuition',
    }).success).toBe(false);
  });

  it('走 OpenAI 图片模型并返回可嵌入页面的 asset URL；usage 取自 providerMetadata', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    mocks.generateImage.mockResolvedValue(imageResult(bytes, 'image/png', { inputTokens: 12, outputTokens: 3 }));
    const usage = vi.fn();
    const result = await generateImageAsset({
      prompt: 'show the geometric intuition', alt: 'Geometric intuition',
    }, 'general', usage, undefined, 's1');

    expect(mocks.getImageModel).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-image-2.5' }));
    expect(mocks.generateImage).toHaveBeenCalledWith(expect.objectContaining({
      model: { modelId: 'gpt-image-2.5' },
      n: 1,
      providerOptions: { openai: { quality: 'medium' } },
    }));
    expect(mocks.generateImage.mock.calls[0][0].prompt).toContain('show the geometric intuition');
    expect(result.output).toMatchObject({ type: 'image', url: expect.stringMatching(/^\/api\/assets\/general\/[a-f0-9-]+\.png$/), alt: 'Geometric intuition' });
    expect(result.asset.path).toMatch(/^assets\/general\/[a-f0-9-]+\.png$/);
    expect(result.asset.content).toBe(Buffer.from(bytes).toString('base64'));
    expect(result.asset.mediaType).toBe('image/png');
    expect(usage).toHaveBeenCalledWith({ inputTokens: 12, outputTokens: 3 });
    expect(mocks.recordUsage).toHaveBeenCalledWith({
      task: 'ingest:image',
      model: 'gpt-image-2.5',
      inputTokens: 12,
      outputTokens: 3,
      subjectId: 's1',
    });
  });

  it('aspectRatio 映射为 gpt-image 支持的 size（横 1536x1024 / 竖 1024x1536 / 方 1024x1024）', async () => {
    mocks.generateImage.mockResolvedValue(imageResult(new Uint8Array([1])));
    await generateImageAsset({ prompt: 'x', alt: 'x', aspectRatio: '16:9' }, 'general');
    await generateImageAsset({ prompt: 'x', alt: 'x', aspectRatio: '3:4' }, 'general');
    await generateImageAsset({ prompt: 'x', alt: 'x', aspectRatio: '1:1' }, 'general');
    await generateImageAsset({ prompt: 'x', alt: 'x' }, 'general');
    const sizes = mocks.generateImage.mock.calls.map((c) => c[0].size);
    expect(sizes).toEqual(['1536x1024', '1024x1536', '1024x1024', undefined]);
    // aspectRatio 不透传给 SDK：OpenAI 图片模型不支持该参数，只会产生 warning。
    expect(mocks.generateImage.mock.calls.every((c) => c[0].aspectRatio === undefined)).toBe(true);
  });

  it('把调用方 abort signal 传给图片模型', async () => {
    const controller = new AbortController();
    mocks.generateImage.mockResolvedValue(imageResult(new Uint8Array([1])));

    await generateImageAsset({ prompt: 'x', alt: 'x' }, 'general', undefined, controller.signal);

    const signal = mocks.generateImage.mock.calls[0][0].abortSignal as AbortSignal;
    expect(signal.aborted).toBe(false);
    controller.abort();
    expect(signal.aborted).toBe(true);
  });

  it('返回的不是 PNG/JPEG/WebP 时拒绝', async () => {
    mocks.generateImage.mockResolvedValue(imageResult(new Uint8Array([1]), 'image/gif'));
    await expect(generateImageAsset({ prompt: 'x', alt: 'x' }, 'general')).rejects.toThrow(/PNG, JPEG, or WebP/);
  });

  it('未注入 enrich 能力时明确拒绝', async () => {
    await expect(imageGenerateTool.handler({ prompt: 'x', alt: 'x' }, ctx())).rejects.toThrow(/only available/i);
  });

  it('拒绝把图片任务回退到文本模型 / 非 OpenAI profile', async () => {
    mocks.resolveTask.mockReturnValueOnce({
      task: 'ingest:image', profileName: 'deepseek', provider: { provider: 'deepseek' }, model: 'deepseek-v4-pro', timeoutMs: 480_000,
      providerOptions: undefined,
    });

    await expect(generateImageAsset({ prompt: 'x', alt: 'x' }, 'general'))
      .rejects.toThrow(/ingest:image.*OpenAI image model/i);
    expect(mocks.generateImage).not.toHaveBeenCalled();
  });
});
