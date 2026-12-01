import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  generateImage: vi.fn(),
  generateText: vi.fn(),
  resolveTask: vi.fn(),
  getImageModel: vi.fn(),
  getLanguageModel: vi.fn(() => ({ modelId: 'gemini-3.1-flash-image' })),
  recordUsage: vi.fn(),
}));
vi.mock('ai', () => ({ experimental_generateImage: mocks.generateImage, generateText: mocks.generateText }));
vi.mock('@/server/llm/task-router', () => ({ resolveTask: mocks.resolveTask }));
vi.mock('@/server/llm/provider-factory', () => ({
  getImageModel: mocks.getImageModel,
  getLanguageModel: mocks.getLanguageModel,
  IMAGE_MODEL_PROVIDERS: ['openai', 'google', 'xai', 'openai-compatible'],
}));
vi.mock('@/server/db/repos/usage-repo', () => ({ recordUsage: mocks.recordUsage }));

import type { ToolContext } from '../../tool-context';
import type { ResolvedTaskRoute } from '@/server/llm/config-schema';
import { generateImageAsset, imageGenerateTool, imageSizing, resolveImageBackend } from '../image-generate';

type Provider = 'openai' | 'google' | 'xai' | 'openai-compatible' | 'deepseek';

function route(provider: Provider, model: string, providerOptions?: Record<string, Record<string, unknown>>): ResolvedTaskRoute {
  return {
    task: 'ingest:image', profileName: `${provider}-img`, provider: { provider }, model,
    maxTokens: 4096, temperature: 0.2, timeoutMs: 480_000, providerOptions,
  } as unknown as ResolvedTaskRoute;
}

function ctx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    subject: { id: 's1', slug: 'general' },
    readPage: vi.fn(async () => null),
    search: vi.fn(async () => []),
    listPages: vi.fn(async () => ({ pages: [], nextCursor: null })),
    ...overrides,
  } as ToolContext;
}

function imageResult(bytes: Uint8Array, mediaType = 'image/png', metadata: Record<string, unknown> = {}) {
  const file = { mediaType, base64: Buffer.from(bytes).toString('base64'), uint8Array: bytes };
  return { image: file, images: [file], warnings: [], responses: [], providerMetadata: metadata };
}

describe('resolveImageBackend', () => {
  it('openai / xai / openai-compatible / google imagen-* → image-model', () => {
    expect(resolveImageBackend(route('openai', 'gpt-image-2.5'))).toBe('image-model');
    expect(resolveImageBackend(route('xai', 'grok-2-image'))).toBe('image-model');
    expect(resolveImageBackend(route('openai-compatible', 'flux-pro'))).toBe('image-model');
    expect(resolveImageBackend(route('google', 'imagen-4.0-fast-generate-001'))).toBe('image-model');
    expect(resolveImageBackend(route('google', 'models/imagen-4.0-generate-001'))).toBe('image-model');
  });

  it('google 非 imagen 模型（Gemini image）→ gemini-text 老路径', () => {
    expect(resolveImageBackend(route('google', 'gemini-3.1-flash-image'))).toBe('gemini-text');
    expect(resolveImageBackend(route('google', 'gemini-2.5-flash-image-preview'))).toBe('gemini-text');
  });

  it('其它 provider → 抛错并列出四家', () => {
    expect(() => resolveImageBackend(route('deepseek', 'deepseek-flash')))
      .toThrow(/ingest:image.*deepseek:deepseek-flash.*openai, google, xai, openai-compatible/);
  });
});

describe('imageSizing', () => {
  it('openai / openai-compatible：aspectRatio 映射为 gpt-image 三档 size', () => {
    expect(imageSizing('openai', '16:9')).toEqual({ size: '1536x1024' });
    expect(imageSizing('openai', '4:3')).toEqual({ size: '1536x1024' });
    expect(imageSizing('openai-compatible', '9:16')).toEqual({ size: '1024x1536' });
    expect(imageSizing('openai', '1:1')).toEqual({ size: '1024x1024' });
    expect(imageSizing('openai', undefined)).toEqual({});
  });

  it('google Imagen：aspectRatio 原样透传', () => {
    expect(imageSizing('google', '16:9')).toEqual({ aspectRatio: '16:9' });
    expect(imageSizing('google', undefined)).toEqual({});
  });

  it('xai：两者都不传（SDK 不支持，只会 warning）', () => {
    expect(imageSizing('xai', '16:9')).toEqual({});
  });
});

describe('image.generate', () => {
  beforeEach(() => {
    mocks.generateImage.mockReset();
    mocks.generateText.mockReset();
    mocks.recordUsage.mockReset();
    mocks.getImageModel.mockReset();
    mocks.resolveTask.mockReset();
    mocks.resolveTask.mockReturnValue(route('openai', 'gpt-image-2.5', { openai: { quality: 'medium' } }));
    mocks.getImageModel.mockImplementation((r: { model: string }) => ({ modelId: r.model }));
  });

  it('工具入参是图注 + 逐项规格（spec 2026-12-01-figure-slots），页面身份不由模型提供', () => {
    const ok = { caption: '坐标变换', items: ['一个直角坐标系。', '一个向量从原点指向 (2, 1)。'] };
    expect(imageGenerateTool.inputSchema.safeParse(ok).success).toBe(true);
    expect(imageGenerateTool.inputSchema.safeParse({ ...ok, style: 'illustration', aspectRatio: '16:9' }).success).toBe(true);
    // 旧契约（一句请求 + alt）不再接受
    expect(imageGenerateTool.inputSchema.safeParse({ prompt: 'show the geometric intuition', alt: 'x' }).success).toBe(false);
    expect(imageGenerateTool.inputSchema.safeParse({ ...ok, pageSlug: 'linear-algebra' }).success).toBe(false);
    expect(imageGenerateTool.inputSchema.safeParse({ ...ok, items: [] }).success).toBe(false);
    expect(imageGenerateTool.inputSchema.safeParse({ ...ok, style: 'photo' }).success).toBe(false);
  });

  it('openai：走图片模型并返回可嵌入页面的 asset URL；usage 取自 providerMetadata', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    mocks.generateImage.mockResolvedValue(imageResult(bytes, 'image/png', { openai: { images: [{ inputTokens: 12, outputTokens: 3 }] } }));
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
    expect(mocks.generateText).not.toHaveBeenCalled();
    expect(result.output).toMatchObject({ type: 'image', url: expect.stringMatching(/^\/api\/assets\/general\/[a-f0-9-]+\.png$/), alt: 'Geometric intuition' });
    expect(result.asset.path).toMatch(/^assets\/general\/[a-f0-9-]+\.png$/);
    expect(result.asset.content).toBe(Buffer.from(bytes).toString('base64'));
    expect(result.asset.mediaType).toBe('image/png');
    expect(usage).toHaveBeenCalledWith({ inputTokens: 12, outputTokens: 3 });
    expect(mocks.recordUsage).toHaveBeenCalledWith({
      task: 'ingest:image', model: 'gpt-image-2.5', inputTokens: 12, outputTokens: 3, subjectId: 's1',
    });
  });

  it('openai：aspectRatio 映射为 size，且不透传 aspectRatio', async () => {
    mocks.generateImage.mockResolvedValue(imageResult(new Uint8Array([1])));
    await generateImageAsset({ prompt: 'x', alt: 'x', aspectRatio: '16:9' }, 'general');
    await generateImageAsset({ prompt: 'x', alt: 'x', aspectRatio: '3:4' }, 'general');
    await generateImageAsset({ prompt: 'x', alt: 'x' }, 'general');
    const sizes = mocks.generateImage.mock.calls.map((c) => c[0].size);
    expect(sizes).toEqual(['1536x1024', '1024x1536', undefined]);
    expect(mocks.generateImage.mock.calls.every((c) => c[0].aspectRatio === undefined)).toBe(true);
  });

  it('google Imagen：走图片模型，aspectRatio 原样透传；无 usage 时回调 undefined、落库由 normalizeTokens 归 0', async () => {
    mocks.resolveTask.mockReturnValue(route('google', 'imagen-4.0-fast-generate-001'));
    mocks.generateImage.mockResolvedValue(imageResult(new Uint8Array([1]), 'image/png', { google: {} }));
    const usage = vi.fn();
    await generateImageAsset({ prompt: 'x', alt: 'x', aspectRatio: '16:9' }, 'general', usage, undefined, 's1');
    expect(mocks.generateImage).toHaveBeenCalledWith(expect.objectContaining({
      model: { modelId: 'imagen-4.0-fast-generate-001' }, aspectRatio: '16:9',
    }));
    expect(mocks.generateImage.mock.calls[0][0].size).toBeUndefined();
    expect(usage).toHaveBeenCalledWith({ inputTokens: undefined, outputTokens: undefined });
    expect(mocks.recordUsage).toHaveBeenCalledWith(expect.objectContaining({ model: 'imagen-4.0-fast-generate-001', subjectId: 's1' }));
  });

  it('xai：走图片模型，不传 size / aspectRatio', async () => {
    mocks.resolveTask.mockReturnValue(route('xai', 'grok-2-image'));
    mocks.generateImage.mockResolvedValue(imageResult(new Uint8Array([1]), 'image/jpeg'));
    const result = await generateImageAsset({ prompt: 'x', alt: 'x', aspectRatio: '16:9' }, 'general');
    const call = mocks.generateImage.mock.calls[0][0];
    expect(call.model).toEqual({ modelId: 'grok-2-image' });
    expect(call.size).toBeUndefined();
    expect(call.aspectRatio).toBeUndefined();
    expect(result.asset.path).toMatch(/\.jpg$/);
  });

  it('openai-compatible：走图片模型，size 映射同 openai', async () => {
    mocks.resolveTask.mockReturnValue(route('openai-compatible', 'flux-pro', { relay: { steps: 4 } }));
    mocks.generateImage.mockResolvedValue(imageResult(new Uint8Array([1])));
    await generateImageAsset({ prompt: 'x', alt: 'x', aspectRatio: '1:1' }, 'general');
    expect(mocks.generateImage).toHaveBeenCalledWith(expect.objectContaining({
      model: { modelId: 'flux-pro' }, size: '1024x1024', providerOptions: { relay: { steps: 4 } },
    }));
  });

  it('google Gemini image：走 generateText + IMAGE 模态老路径，比例写进 prompt，usage 取 result.usage', async () => {
    mocks.resolveTask.mockReturnValue(route('google', 'gemini-3.1-flash-image', { google: { imageConfig: { imageSize: '1K' } } }));
    const bytes = new Uint8Array([9, 9]);
    mocks.generateText.mockResolvedValue({
      files: [{ mediaType: 'image/png', base64: Buffer.from(bytes).toString('base64'), uint8Array: bytes }],
      usage: { inputTokens: 7, outputTokens: 2 },
    });
    const usage = vi.fn();
    const result = await generateImageAsset({ prompt: 'orbit', alt: 'Orbit', aspectRatio: '16:9' }, 'general', usage, undefined, 's1');

    expect(mocks.generateImage).not.toHaveBeenCalled();
    expect(mocks.getImageModel).not.toHaveBeenCalled();
    expect(mocks.getLanguageModel).toHaveBeenCalledWith(expect.objectContaining({ model: 'gemini-3.1-flash-image' }));
    const call = mocks.generateText.mock.calls[0][0];
    expect(call.prompt).toContain('Aspect ratio: 16:9');
    expect(call.maxOutputTokens).toBe(4096);
    expect(call.providerOptions).toEqual({ google: { imageConfig: { imageSize: '1K' }, responseModalities: ['IMAGE'] } });
    expect(usage).toHaveBeenCalledWith({ inputTokens: 7, outputTokens: 2 });
    expect(mocks.recordUsage).toHaveBeenCalledWith({
      task: 'ingest:image', model: 'gemini-3.1-flash-image', inputTokens: 7, outputTokens: 2, subjectId: 's1',
    });
    expect(result.asset.content).toBe(Buffer.from(bytes).toString('base64'));
  });

  it('把调用方 abort signal 传给图片模型（两条路径）', async () => {
    const controller = new AbortController();
    mocks.generateImage.mockResolvedValue(imageResult(new Uint8Array([1])));
    await generateImageAsset({ prompt: 'x', alt: 'x' }, 'general', undefined, controller.signal);
    const signal = mocks.generateImage.mock.calls[0][0].abortSignal as AbortSignal;
    expect(signal.aborted).toBe(false);
    controller.abort();
    expect(signal.aborted).toBe(true);

    mocks.resolveTask.mockReturnValue(route('google', 'gemini-3.1-flash-image'));
    mocks.generateText.mockResolvedValue({ files: [{ mediaType: 'image/png', base64: 'AQ==', uint8Array: new Uint8Array([1]) }], usage: {} });
    const c2 = new AbortController();
    await generateImageAsset({ prompt: 'x', alt: 'x' }, 'general', undefined, c2.signal);
    const s2 = mocks.generateText.mock.calls[0][0].abortSignal as AbortSignal;
    c2.abort();
    expect(s2.aborted).toBe(true);
  });

  it('返回的不是 PNG/JPEG/WebP 时拒绝', async () => {
    mocks.generateImage.mockResolvedValue(imageResult(new Uint8Array([1]), 'image/gif'));
    await expect(generateImageAsset({ prompt: 'x', alt: 'x' }, 'general')).rejects.toThrow(/PNG, JPEG, or WebP/);
  });

  it('未注入 enrich 能力时明确拒绝', async () => {
    await expect(imageGenerateTool.handler({ caption: 'x', items: ['y'] }, ctx())).rejects.toThrow(/only available/i);
  });

  it('拒绝把图片任务回退到文本模型', async () => {
    mocks.resolveTask.mockReturnValue(route('deepseek', 'deepseek-v4-pro'));
    await expect(generateImageAsset({ prompt: 'x', alt: 'x' }, 'general'))
      .rejects.toThrow(/ingest:image.*openai, google, xai, openai-compatible/);
    expect(mocks.generateImage).not.toHaveBeenCalled();
    expect(mocks.generateText).not.toHaveBeenCalled();
  });
});
