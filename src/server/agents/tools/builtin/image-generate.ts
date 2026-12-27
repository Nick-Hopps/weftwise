import { experimental_generateImage as generateImage, generateText } from 'ai';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ToolDef } from '../../types';
import type { ToolContext } from '../tool-context';
import {
  FigureToolInputSchema,
  type FigureToolInput,
  type ImageGenerateInput,
} from '@/lib/contracts';
import { getImageModel, getLanguageModel, IMAGE_MODEL_PROVIDERS } from '@/server/llm/provider-factory';
import { guardImageModel, guardLanguageModel } from '@/server/llm/dispatch-guard';
import type { ResolvedTaskRoute } from '@/server/llm/config-schema';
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

/** enricher 工具的返回：通过核查返回图片，否则返回失败原因（不抛错，模型据此不插图）。 */
export const FigureToolOutputSchema = z.union([
  ImageGenerateOutputSchema,
  z.object({ type: z.literal('failed'), reason: z.string(), problems: z.array(z.string()) }),
]);
export type FigureToolOutput = z.infer<typeof FigureToolOutputSchema>;

export type ImageUsage = { inputTokens?: number; outputTokens?: number };
type GeneratedImageFile = { mediaType: string; base64: string; uint8Array: Uint8Array };

/** 只对 `IMAGE_MEDIA_TYPES` 内的 media type 有意义：其余一律先被白名单挡掉。 */
export function extensionForMediaType(mediaType: string): 'png' | 'jpg' | 'webp' {
  if (mediaType === 'image/png') return 'png';
  if (mediaType === 'image/webp') return 'webp';
  return 'jpg';
}

export type ImageBackend = 'image-model' | 'gemini-text';

/** Imagen 模型 ID，容忍 `models/` 前缀（Google ListModels 返回的全名形态）。 */
const IMAGEN_MODEL_ID = /(^|\/)imagen-/;

/**
 * 按 route 决定生图后端：
 * - google 且模型不是 `imagen-*`（即 Gemini image 系列）→ `generateText` + IMAGE 模态老路径；
 * - openai / google Imagen / xai / openai-compatible → `generateImage` 图片模型路径；
 * - 其余 provider 不支持生图，fail-fast 并列出四家。
 */
export function resolveImageBackend(route: Pick<ResolvedTaskRoute, 'provider' | 'model'>): ImageBackend {
  const provider = route.provider.provider;
  if (provider === 'google' && !IMAGEN_MODEL_ID.test(route.model)) return 'gemini-text';
  if ((IMAGE_MODEL_PROVIDERS as readonly string[]).includes(provider)) return 'image-model';
  throw new Error(
    `Task "ingest:image" must resolve to an image-capable profile; got ${provider}:${route.model}. ` +
    `Supported providers: ${IMAGE_MODEL_PROVIDERS.join(', ')}. Configure an explicit ingest:image route in llm-config.json.`,
  );
}

/**
 * 按供应商把 `aspectRatio` 翻译成 SDK 参数：
 * - openai / openai-compatible：gpt-image 系列不支持 aspectRatio，只认三档 size（横 / 竖 / 方）；
 * - google Imagen：原生支持 aspectRatio，原样透传；
 * - xai：两者都不支持，传了只会产生 warning，一律不传。
 */
export function imageSizing(
  provider: string,
  aspectRatio: ImageGenerateInput['aspectRatio'],
): { size?: `${number}x${number}`; aspectRatio?: `${number}:${number}` } {
  if (!aspectRatio) return {};
  switch (provider) {
    case 'openai':
    case 'openai-compatible':
      switch (aspectRatio) {
        case '1:1': return { size: '1024x1024' };
        case '4:3':
        case '16:9': return { size: '1536x1024' };
        case '3:4':
        case '9:16': return { size: '1024x1536' };
        default: return {};
      }
    case 'google':
      return { aspectRatio };
    default:
      return {};
  }
}

/** OpenAI 图片响应的 token 用量不在 result.usage，而在 providerMetadata.<provider>.images[i]；其它供应商通常为空。 */
function usageFromProviderMetadata(metadata: Record<string, unknown> | undefined): ImageUsage {
  const first = Object.values(metadata ?? {})
    .map((ns) => (ns as { images?: Array<Record<string, unknown>> } | undefined)?.images?.[0])
    .find((img) => img !== undefined);
  const pick = (key: string) => (typeof first?.[key] === 'number' ? (first[key] as number) : undefined);
  return { inputTokens: pick('inputTokens'), outputTokens: pick('outputTokens') };
}

function buildPrompt(input: ImageGenerateInput, includeAspectRatio: boolean): string {
  return [
    'Create one educational illustration for a knowledge-base article.',
    'The image must explain the requested concept visually, contain no illegible text, logos, watermarks, or invented labels.',
    `Request: ${input.prompt}`,
    input.style ? `Visual style: ${input.style}` : '',
    includeAspectRatio && input.aspectRatio ? `Aspect ratio: ${input.aspectRatio}` : '',
  ].filter(Boolean).join('\n');
}

async function generateViaImageModel(
  route: ResolvedTaskRoute,
  prompt: string,
  aspectRatio: ImageGenerateInput['aspectRatio'],
  abortSignal: AbortSignal,
  assertCanDispatch?: () => void,
): Promise<{ files: GeneratedImageFile[]; usage: ImageUsage }> {
  const result = await generateImage({
    model: guardImageModel(getImageModel(route), assertCanDispatch),
    prompt,
    n: 1,
    ...imageSizing(route.provider.provider, aspectRatio),
    maxRetries: route.maxRetries,
    headers: route.headers,
    abortSignal,
    providerOptions: route.providerOptions,
  });
  return { files: result.images, usage: usageFromProviderMetadata(result.providerMetadata) };
}

/** Gemini image 系列没有独立图片端点：走 generateText 并要求 IMAGE 模态，位图从 result.files 取。 */
async function generateViaGeminiText(
  route: ResolvedTaskRoute,
  prompt: string,
  abortSignal: AbortSignal,
  assertCanDispatch?: () => void,
): Promise<{ files: GeneratedImageFile[]; usage: ImageUsage }> {
  const googleOptions = route.providerOptions?.google ?? {};
  const result = await generateText({
    model: guardLanguageModel(getLanguageModel(route), assertCanDispatch),
    prompt,
    maxOutputTokens: route.maxTokens,
    temperature: route.temperature,
    maxRetries: route.maxRetries,
    headers: route.headers,
    abortSignal,
    providerOptions: {
      ...route.providerOptions,
      google: { ...googleOptions, responseModalities: ['IMAGE'] },
    },
  });
  return { files: result.files, usage: result.usage ?? {} };
}

export interface GeneratedImageBytes {
  bytes: Uint8Array;
  base64: string;
  mediaType: string;
}

/**
 * 生图的公共底层：按 `ingest:image` 路由出一张图并返回字节。提示词由调用方给出——
 * `includeAspectRatio` 为真表示当前后端（Gemini image 老路径）不接受尺寸参数，比例须写进提示词。
 * 用量记录、媒体类型白名单与 8 MiB 上限都在这里，调用方不必重复。
 */
export async function generateImageBytes(opts: {
  buildPrompt: (includeAspectRatio: boolean) => string;
  aspectRatio?: ImageGenerateInput['aspectRatio'];
  onUsage?: (usage: ImageUsage) => void;
  abortSignal?: AbortSignal;
  assertCanDispatch?: () => void;
  subjectId?: string;
}): Promise<GeneratedImageBytes> {
  const route = resolveTask('ingest:image');
  const backend = resolveImageBackend(route);
  const timeout = AbortSignal.timeout(route.timeoutMs);
  const signal = opts.abortSignal ? AbortSignal.any([opts.abortSignal, timeout]) : timeout;
  const generation = backend === 'gemini-text'
    ? generateViaGeminiText(route, opts.buildPrompt(true), signal, opts.assertCanDispatch)
    : generateViaImageModel(route, opts.buildPrompt(false), opts.aspectRatio, signal, opts.assertCanDispatch);
  const { files, usage } = await generation.catch(error => {
    // SDK 可把停止原因封装成 RetryError。冲突和取消必须按原原因传回。
    opts.assertCanDispatch?.();
    throw error;
  });

  opts.onUsage?.(usage);
  try {
    recordUsage({
      task: route.task,
      model: route.model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      ...(opts.subjectId ? { subjectId: opts.subjectId } : {}),
    });
  } catch (err) {
    console.warn('[usage] image generation record failed (ignored)', err);
  }

  const file = files.find((candidate) => IMAGE_MEDIA_TYPES.has(candidate.mediaType));
  if (!file) throw new Error('image.generate did not return a PNG, JPEG, or WebP image');
  if (file.uint8Array.byteLength > ASSET_MAX_BYTES) throw new Error('image.generate returned an image over 8 MiB');
  return { bytes: file.uint8Array, base64: file.base64, mediaType: file.mediaType };
}

export async function generateImageAsset(
  input: ImageGenerateInput,
  subjectSlug: string,
  onUsage?: (usage: ImageUsage) => void,
  abortSignal?: AbortSignal,
  subjectId?: string,
): Promise<{ output: ImageGenerateOutput; asset: { path: string; content: string; mediaType: string } }> {
  const file = await generateImageBytes({
    buildPrompt: (includeAspectRatio) => buildPrompt(input, includeAspectRatio),
    aspectRatio: input.aspectRatio,
    onUsage,
    abortSignal,
    subjectId,
  });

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

export const imageGenerateTool: ToolDef<FigureToolInput, FigureToolOutput> = {
  name: 'image.generate',
  source: 'builtin',
  description:
    'Generate one explanatory raster image for the current page. Give a one-sentence caption (also the alt text) and an itemised '
    + 'specification: each item is one fact that can be checked against the picture (what is shown, where it is, any quoted text). '
    + 'style "diagram" (default) is a precise line diagram; "illustration" shows what something looks like. The image is checked '
    + 'against every item and regenerated if it does not match. Returns { type: "image", url } to embed, or { type: "failed" } — '
    + 'then insert no image.',
  inputSchema: FigureToolInputSchema,
  outputSchema: FigureToolOutputSchema,
  sideEffect: 'none',
  async handler(input, ctx: ToolContext) {
    if (!ctx.generateImage) throw new Error('image.generate is only available during page enrichment');
    return ctx.generateImage(input);
  },
};
