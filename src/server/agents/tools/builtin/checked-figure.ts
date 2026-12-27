/**
 * 公共能力：核查过的图。「生成 → 核查 → 不合格重画」，通过后转成 WebP 交给调用方入库。
 *
 * 两个调用方都在 ingest 与 re-enrich 共用的 enrich 阶段里：代码填 writer 留下的图位，
 * 以及 enricher 的 `image.generate` 工具。卡片例图、选区配图不走这里，仍直接用
 * `generateImageAsset`。设计稿见 `docs/specs/2026-12-01-figure-slots.md`。
 *
 * 失败不抛错而是返回结果：一张图画不出来只影响它自己，不应让整页或整单失败。
 * 唯一的例外是调用方取消——那是控制流，原样抛出。
 */
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { generateImageBytes, type ImageGenerateOutput, type ImageUsage } from './image-generate';
import {
  IMAGE_CHECK_TASK,
  generateStructuredOutput,
  isImageCheckConfigured,
  type StructuredOutputImage,
} from '@/server/llm/provider-registry';
import {
  FIGURE_CHECK_SYSTEM_PROMPT,
  FigureCheckSchema,
  buildFigureCheckUserPrompt,
  figureCheckVerdict,
  type FigureCheckVerdict,
} from '@/server/llm/prompts/figure-check-prompt';
import { fitDiagramForStorage } from '@/server/wiki/figure-trim';
import { DEFAULT_FIGURE_ASPECT, DEFAULT_FIGURE_STYLE, type FigureAspect, type FigureStyle } from '@/server/wiki/figure-slot';

/** 一张图最多生成几次（含重画）。 */
export const FIGURE_MAX_GENERATIONS = 3;
/** 单次任务的生图尝试上限：图位与 enricher 工具共用。图片通道不返回用量，token 预算看不到这笔开销。 */
export const FIGURE_ATTEMPTS_PER_JOB = 30;
/** 核查前把图缩到的长边像素。 */
export const FIGURE_CHECK_IMAGE_EDGE = 1024;
/** 入库 WebP 的质量。 */
export const FIGURE_WEBP_QUALITY = 90;

export interface FigureAttemptBudget {
  /** 还有额度则扣一次并返回 true；用完返回 false。 */
  tryConsume(): boolean;
  readonly used: number;
  readonly limit: number;
}

export function createFigureAttemptBudget(limit: number = FIGURE_ATTEMPTS_PER_JOB): FigureAttemptBudget {
  let used = 0;
  return {
    tryConsume() {
      if (used >= limit) return false;
      used += 1;
      return true;
    },
    get used() { return used; },
    limit,
  };
}

// 两份包装语都是实测定稿的文字，改动前先重跑实测。illustration 是 T0b 定稿（docs/specs/2026-12-01-figure-slots.md）。
// diagram 的首尾两句 2026-12-02 改为「按实物本来的样子画」（docs/specs/2026-12-02-figure-realistic-wrapper.md）：
// 旧文字要求白底深色线，画出来多是黑白线稿、偶尔上色，风格不稳定。没有实物可言的图（坐标图、乐谱）在新文字下仍是线稿。
// 白底必须留着：入库前按白底裁留白（toStoredImage）。
// 第二句原先还禁「decoration」，与「按实物本色画」相互拉扯，按 Nick 的意见去掉（最终文字的实测见 spec 第三轮）。
const DIAGRAM_WRAPPER = [
  'Draw one clean technical diagram for a textbook, showing the object the way it really looks. Accuracy matters more than style.',
  'Follow the specification below exactly. Every numbered item is a requirement. Do not add any element or label that the specification does not list.',
  'An element described as being inside a cell, space or region must sit clearly inside it, never on a boundary line between two cells.',
  'Render every quoted text string exactly as written, character for character.',
  'White background. Give the object its natural colours and simple, flat shading so it is recognisable as the real thing; keep marks, lines and text crisp and high-contrast against it. No title, no caption, no watermark.',
];
const ILLUSTRATION_WRAPPER = [
  'Create one clear educational illustration for a textbook. It shows what something looks like, so the depicted objects must be accurate and easy to read; keep the picture uncluttered.',
  'Follow the specification below exactly. Every numbered item is a requirement about what must be visible. Do not add objects, people, symbols or decoration that the specification does not list.',
  'Counts and left/right or above/below arrangements stated in the specification must be exactly as written, and every counted part must be clearly visible.',
  'Do not render any text, labels, captions or watermarks unless an item gives a quoted string to show.',
];

export function buildFigurePrompt(input: {
  style?: FigureStyle;
  caption: string;
  items: readonly string[];
  /** 上一张未满足的条目；重画时附上。 */
  feedback?: readonly string[];
  /** 仅当生图后端不接受尺寸参数时传入，比例写进提示词。 */
  aspectRatio?: FigureAspect;
}): string {
  const wrapper = (input.style ?? DEFAULT_FIGURE_STYLE) === 'illustration' ? ILLUSTRATION_WRAPPER : DIAGRAM_WRAPPER;
  return [
    ...wrapper,
    '',
    `Subject (context only, do not render this sentence): ${input.caption}`,
    'Specification:',
    ...input.items.map((item, index) => `${index + 1}. ${item}`),
    ...(input.feedback && input.feedback.length > 0
      ? ['', 'The previous attempt was rejected. Fix these problems in particular:', ...input.feedback.map((problem) => `- ${problem}`)]
      : []),
    ...(input.aspectRatio ? ['', `Aspect ratio: ${input.aspectRatio}`] : []),
  ].join('\n');
}

/** 核查用图：缩到长边 1024 的 JPEG（不放大）。只影响发给核查模型的那份，入库的图另算。 */
export async function toCheckImage(bytes: Uint8Array): Promise<StructuredOutputImage> {
  const data = await sharp(bytes)
    .resize({ width: FIGURE_CHECK_IMAGE_EDGE, height: FIGURE_CHECK_IMAGE_EDGE, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 90 })
    .toBuffer();
  return { data: new Uint8Array(data), mediaType: 'image/jpeg' };
}

/**
 * 入库用图：转 WebP。生图通道返回的 PNG 每张 1–2.5MB，且不理会输出格式参数。
 * `diagram` 先裁掉四周留白、再把长边缩到 640：画布固定而内容常只占中间一条，线稿又画得很稀，
 * 原样入库的话图在正文里占掉大半屏、图里的字是正文的两倍多（阅读页按像素的一半显示资产图）。
 * `illustration` 是满幅画面、包装语不要求白底，原样入库。核查看的是裁之前的整张图。
 */
export async function toStoredImage(bytes: Uint8Array, style: FigureStyle = DEFAULT_FIGURE_STYLE): Promise<Uint8Array> {
  const image = style === 'diagram' ? (await fitDiagramForStorage(bytes)).image : sharp(bytes);
  return new Uint8Array(await image.webp({ quality: FIGURE_WEBP_QUALITY }).toBuffer());
}

export interface CheckedFigureDeps {
  isCheckConfigured(): boolean;
  generate(args: {
    buildPrompt: (includeAspectRatio: boolean) => string;
    aspectRatio: FigureAspect;
    abortSignal?: AbortSignal;
    assertCanDispatch?: () => void;
  }): Promise<{ bytes: Uint8Array }>;
  check(args: {
    items: readonly string[];
    image: StructuredOutputImage;
    abortSignal?: AbortSignal;
    assertCanDispatch?: () => void;
  }): Promise<FigureCheckVerdict>;
  toCheckImage(bytes: Uint8Array): Promise<StructuredOutputImage>;
  toStoredImage(bytes: Uint8Array, style?: FigureStyle): Promise<Uint8Array>;
}

/** 生产依赖：`ingest:image` 生图、`ingest:image-check` 核查、sharp 转码。 */
export function createCheckedFigureDeps(opts: {
  subjectId?: string;
  onImageUsage?: (usage: ImageUsage) => void;
  /** 核查调用的用量；ingest 用它把视觉核查的 token 计入任务预算。 */
  onCheckUsage?: (usage: ImageUsage) => void;
} = {}): CheckedFigureDeps {
  return {
    isCheckConfigured: isImageCheckConfigured,
    generate: ({ buildPrompt, aspectRatio, abortSignal, assertCanDispatch }) => generateImageBytes({
      buildPrompt,
      aspectRatio,
      abortSignal,
      assertCanDispatch,
      onUsage: opts.onImageUsage,
      subjectId: opts.subjectId,
    }),
    async check({ items, image, abortSignal, assertCanDispatch }) {
      const result = await generateStructuredOutput(
        IMAGE_CHECK_TASK,
        FigureCheckSchema,
        FIGURE_CHECK_SYSTEM_PROMPT,
        buildFigureCheckUserPrompt(items),
        {},
        { images: [image], abortSignal, assertCanDispatch, usageSubjectId: opts.subjectId, onUsage: opts.onCheckUsage },
      );
      return figureCheckVerdict(result, items);
    },
    toCheckImage,
    toStoredImage,
  };
}

export type CheckedFigureFailure =
  | 'check-not-configured'
  | 'job-budget-exhausted'
  | 'check-failed'
  | 'generation-failed';

export type CheckedFigureResult =
  | {
      ok: true;
      output: ImageGenerateOutput;
      asset: { path: string; content: string; mediaType: string };
      generations: number;
    }
  | { ok: false; reason: CheckedFigureFailure; problems: string[]; generations: number };

export type CheckedFigureEvent =
  | { phase: 'check-failed' | 'generation-failed'; generation: number; problems: string[] }
  | { phase: 'passed'; generation: number };

export interface CheckedFigureInput {
  caption: string;
  items: readonly string[];
  style?: FigureStyle;
  aspectRatio?: FigureAspect;
  subjectSlug: string;
  /** 任务级的生图尝试额度，图位与 enricher 工具共用同一个。 */
  budget: FigureAttemptBudget;
  assertCanDispatch?: () => void;
  abortSignal?: AbortSignal;
  onEvent?: (event: CheckedFigureEvent) => void;
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export async function generateCheckedFigure(
  input: CheckedFigureInput,
  deps: CheckedFigureDeps = createCheckedFigureDeps(),
): Promise<CheckedFigureResult> {
  // 宁可没图，也不放没核查过的图。
  if (!deps.isCheckConfigured()) return { ok: false, reason: 'check-not-configured', problems: [], generations: 0 };

  const aspectRatio = input.aspectRatio ?? DEFAULT_FIGURE_ASPECT;
  const rethrowIfStopped = (err: unknown) => {
    if (input.abortSignal?.aborted) throw input.abortSignal.reason ?? err;
    // 最后一次失败后不会再进入循环。停派中断的请求不能当成单图失败写入降级断点。
    input.assertCanDispatch?.();
  };

  let generations = 0;
  let checked = 0;
  let feedback: string[] = [];
  let problems: string[] = [];

  while (generations < FIGURE_MAX_GENERATIONS) {
    input.abortSignal?.throwIfAborted();
    input.assertCanDispatch?.();
    if (!input.budget.tryConsume()) return { ok: false, reason: 'job-budget-exhausted', problems, generations };
    generations += 1;

    let bytes: Uint8Array;
    try {
      ({ bytes } = await deps.generate({
        buildPrompt: (includeAspectRatio) => buildFigurePrompt({
          style: input.style,
          caption: input.caption,
          items: input.items,
          feedback,
          aspectRatio: includeAspectRatio ? aspectRatio : undefined,
        }),
        aspectRatio,
        abortSignal: input.abortSignal,
        assertCanDispatch: input.assertCanDispatch,
      }));
    } catch (err) {
      rethrowIfStopped(err);
      problems = [`生图失败：${errorText(err)}`];
      input.onEvent?.({ phase: 'generation-failed', generation: generations, problems });
      continue;
    }

    checked += 1;
    const verdict = await checkWithRetry(deps, input, bytes, rethrowIfStopped);
    if (verdict.ok) {
      const stored = await deps.toStoredImage(bytes, input.style);
      const filename = `${randomUUID()}.webp`;
      const path = `assets/${input.subjectSlug}/${filename}`;
      input.onEvent?.({ phase: 'passed', generation: generations });
      return {
        ok: true,
        output: { type: 'image', path, url: `/api/assets/${input.subjectSlug}/${filename}`, alt: input.caption },
        asset: { path, content: Buffer.from(stored).toString('base64'), mediaType: 'image/webp' },
        generations,
      };
    }
    problems = verdict.problems;
    // 核查调用本身失败不是图的问题，不写进重画提示词。
    feedback = verdict.fromCheckError ? [] : verdict.problems;
    input.onEvent?.({ phase: 'check-failed', generation: generations, problems });
  }

  return { ok: false, reason: checked > 0 ? 'check-failed' : 'generation-failed', problems, generations };
}

/** 核查调用出错（网络、解析失败）时对同一张图重试一次；仍失败按未通过处理。 */
async function checkWithRetry(
  deps: CheckedFigureDeps,
  input: CheckedFigureInput,
  bytes: Uint8Array,
  rethrowIfStopped: (err: unknown) => void,
): Promise<FigureCheckVerdict & { fromCheckError?: boolean }> {
  const image = await deps.toCheckImage(bytes);
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    input.assertCanDispatch?.();
    try {
      return await deps.check({
        items: input.items, image, abortSignal: input.abortSignal, assertCanDispatch: input.assertCanDispatch,
      });
    } catch (err) {
      rethrowIfStopped(err);
      lastError = err;
    }
  }
  return { ok: false, problems: [`核查调用失败：${errorText(lastError)}`], fromCheckError: true };
}
