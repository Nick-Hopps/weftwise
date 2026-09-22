import { experimental_generateImage as generateImage } from 'ai';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ToolDef } from '../../types';
import type { ToolContext } from '../tool-context';
import {
  ImageGenerateInputSchema,
  type ImageGenerateInput,
} from '@/lib/contracts';
import { getImageModel } from '@/server/llm/provider-factory';
import { resolveTask } from '@/server/llm/task-router';
import { recordUsage } from '@/server/db/repos/usage-repo';

const ASSET_MAX_BYTES = 8 * 1024 * 1024;
/** 可进 vault 的图片 media type 白名单（资产路径校验只认这三种的扩展名）。 */
export const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export { ImageGenerateInputSchema } from '@/lib/contracts';
export type { ImageGenerateInput } from '@/lib/contracts';

export const ImageGenerateOutputSchema = z.object({
  type: z.literal('image'),
  path: z.string(),
  url: z.string(),
  alt: z.string(),
});

export type ImageGenerateOutput = z.infer<typeof ImageGenerateOutputSchema>;

/** 只对 `IMAGE_MEDIA_TYPES` 内的 media type 有意义：其余一律先被白名单挡掉。 */
export function extensionForMediaType(mediaType: string): 'png' | 'jpg' | 'webp' {
  if (mediaType === 'image/png') return 'png';
  if (mediaType === 'image/webp') return 'webp';
  return 'jpg';
}

/**
 * gpt-image 系列不支持 aspectRatio，只认三档 size；按横 / 竖 / 方归并，
 * 未指定时交给模型默认（auto）。
 */
function sizeForAspectRatio(aspectRatio: ImageGenerateInput['aspectRatio']): `${number}x${number}` | undefined {
  switch (aspectRatio) {
    case '1:1': return '1024x1024';
    case '4:3':
    case '16:9': return '1536x1024';
    case '3:4':
    case '9:16': return '1024x1536';
    default: return undefined;
  }
}

/** OpenAI 图片响应的 token 用量不在 result.usage，而在 providerMetadata.openai.images[i]。 */
function usageFromProviderMetadata(
  metadata: Record<string, unknown> | undefined,
): { inputTokens?: number; outputTokens?: number } {
  const openai = metadata?.openai as { images?: Array<Record<string, unknown>> } | undefined;
  const first = openai?.images?.[0];
  const pick = (key: string) => (typeof first?.[key] === 'number' ? (first[key] as number) : undefined);
  return { inputTokens: pick('inputTokens'), outputTokens: pick('outputTokens') };
}

export async function generateImageAsset(
  input: ImageGenerateInput,
  subjectSlug: string,
  onUsage?: (usage: { inputTokens?: number; outputTokens?: number }) => void,
  abortSignal?: AbortSignal,
  subjectId?: string,
): Promise<{ output: ImageGenerateOutput; asset: { path: string; content: string; mediaType: string } }> {
  const route = resolveTask('ingest:image');
  if (route.provider.provider !== 'openai') {
    throw new Error(
      `Task "ingest:image" must resolve to an OpenAI image model; got ${route.provider.provider}:${route.model}. ` +
      'Configure an explicit ingest:image route in llm-config.json.',
    );
  }
  const timeout = AbortSignal.timeout(route.timeoutMs);
  const result = await generateImage({
    model: getImageModel(route),
    prompt: [
      'Create one educational illustration for a knowledge-base article.',
      'The image must explain the requested concept visually, contain no illegible text, logos, watermarks, or invented labels.',
      `Request: ${input.prompt}`,
      input.style ? `Visual style: ${input.style}` : '',
    ].filter(Boolean).join('\n'),
    n: 1,
    size: sizeForAspectRatio(input.aspectRatio),
    maxRetries: route.maxRetries,
    headers: route.headers,
    abortSignal: abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout,
    providerOptions: route.providerOptions,
  });

  const usage = usageFromProviderMetadata(result.providerMetadata);
  onUsage?.(usage);
  try {
    recordUsage({
      task: route.task,
      model: route.model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      ...(subjectId ? { subjectId } : {}),
    });
  } catch (err) {
    console.warn('[usage] image generation record failed (ignored)', err);
  }

  const file = result.images.find((candidate) => IMAGE_MEDIA_TYPES.has(candidate.mediaType));
  if (!file) throw new Error('image.generate did not return a PNG, JPEG, or WebP image');
  if (file.uint8Array.byteLength > ASSET_MAX_BYTES) throw new Error('image.generate returned an image over 8 MiB');

  const extension = extensionForMediaType(file.mediaType);
  const filename = `${randomUUID()}.${extension}`;
  const path = `assets/${subjectSlug}/${filename}`;
  return {
    output: {
      type: 'image',
      path,
      url: `/api/assets/${subjectSlug}/${filename}`,
      alt: input.alt,
    },
    asset: { path, content: file.base64, mediaType: file.mediaType },
  };
}

export const imageGenerateTool: ToolDef<ImageGenerateInput, ImageGenerateOutput> = {
  name: 'image.generate',
  source: 'builtin',
  description: 'Generate one explanatory raster image for the current enrich page and return a Markdown-ready asset URL.',
  inputSchema: ImageGenerateInputSchema,
  outputSchema: ImageGenerateOutputSchema,
  sideEffect: 'none',
  async handler(input, ctx: ToolContext) {
    if (!ctx.generateImage) throw new Error('image.generate is only available during page enrichment');
    return ctx.generateImage(input);
  },
};
