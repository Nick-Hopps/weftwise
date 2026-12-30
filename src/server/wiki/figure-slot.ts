/**
 * 图位（`figure` 围栏块）的确定性解析与替换。
 *
 * writer 在正文该出图的位置留一个图位，内容是图注、无图说明、理由和逐项规格；enrich 阶段开头由代码
 * 把它换成带图的 `[!diagram]` callout，生成或核查失败时退化成文字说明。本模块只做
 * 文本层面的事：找出图位、渲染两种替换形态、按位置替换。不调用模型，不做 I/O。
 * 设计稿见 `docs/specs/2026-12-01-figure-slots.md`。
 *
 * 与 `bare-callout.ts` / `quiz-separator.ts` 同一手法：用和渲染侧相同的 remark 插件集解析，
 * 只在原始文本上按 offset 切换，图位之外的内容逐字节保留。
 *
 * **已知边界**：只认顶层的围栏块。引用块、列表项里的 `figure` 围栏不识别也不替换——
 * 在那些上下文里逐行加 `> ` 会破坏外层结构。
 */
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { Code as MdastCode, Root as MdastRoot } from 'mdast';

export const FIGURE_FENCE_LANG = 'figure';
/** 规格（全部条目）的字符上限：生图工具入参上限 4000，留出包装语余量。 */
export const FIGURE_SPEC_MAX_CHARS = 3000;
export const FIGURE_ASPECTS = ['1:1', '4:3', '3:4', '16:9', '9:16'] as const;
export type FigureAspect = (typeof FIGURE_ASPECTS)[number];
export const DEFAULT_FIGURE_ASPECT: FigureAspect = '4:3';
/**
 * 图的类型，只决定生图用哪份包装语：`diagram` 是位置、数量、文字要精确的线条示意图，
 * `illustration` 是表现外观的插画。核查用同一套判据，不分类型。
 */
export const FIGURE_STYLES = ['diagram', 'illustration'] as const;
export type FigureStyle = (typeof FIGURE_STYLES)[number];
export const DEFAULT_FIGURE_STYLE: FigureStyle = 'diagram';

export type FigureSlotProblem = 'missing-caption' | 'no-items' | 'spec-too-long' | 'unclosed';

export interface FigureSlot {
  /** 图位在原文里的起止 offset，`markdown.slice(start, end)` 即整个围栏块。 */
  start: number;
  end: number;
  /** 一句话图注，同时用作图片 alt；缺失时为空串。 */
  caption: string;
  /** 这里为什么文字讲不清；只给 writer 自检用，不进页面。 */
  why: string;
  /** 读者无需看到图就能理解的说明。兼容旧版图位。 */
  fallback?: string;
  /** 合法取值才保留，缺失或非法为 undefined（调用方用 `DEFAULT_FIGURE_STYLE`）。 */
  style?: FigureStyle;
  /** 合法取值才保留，缺失或非法为 undefined（调用方用 `DEFAULT_FIGURE_ASPECT`）。 */
  aspect?: FigureAspect;
  /** 逐项规格，每条是一件可对着图核对的事实。 */
  items: string[];
  /** 非空表示这个图位不能送去生图，只能退化成文字说明。 */
  problems: FigureSlotProblem[];
}

const parser = unified().use(remarkParse).use(remarkFrontmatter, ['yaml']).use(remarkGfm).use(remarkMath);

const HEADER_RE = /^(caption|why|fallback|style|aspect)\s*[:：]\s*(.*)$/i;
const SEPARATOR_RE = /^-{3,}\s*$/;
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+[.)、])\s+(.*)$/;

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

function parseBody(body: string): Pick<FigureSlot, 'caption' | 'why' | 'fallback' | 'style' | 'aspect' | 'items'> {
  const lines = body.split(/\r?\n/);
  const sep = lines.findIndex((line) => SEPARATOR_RE.test(line));
  const header: Record<string, string> = {};
  const items: string[] = [];
  // 没有分隔线时宽容处理：开头连续的 `key: value` 行算头部，其余算条目。
  let inHeader = true;

  lines.forEach((line, index) => {
    if (index === sep) { inHeader = false; return; }
    if (line.trim() === '') return;
    if (inHeader) {
      const match = HEADER_RE.exec(line.trim());
      if (match) { header[match[1].toLowerCase()] = match[2].trim(); return; }
      if (sep !== -1) return; // 有分隔线时，头部里认不出的行直接忽略
      inHeader = false;
    }
    const item = LIST_ITEM_RE.exec(line);
    if (item) items.push(item[1].trim());
    else if (items.length > 0) items[items.length - 1] = `${items[items.length - 1]} ${line.trim()}`;
    else items.push(line.trim());
  });

  const aspect = (FIGURE_ASPECTS as readonly string[]).includes(header.aspect ?? '') ? (header.aspect as FigureAspect) : undefined;
  const styleRaw = (header.style ?? '').toLowerCase();
  const style = (FIGURE_STYLES as readonly string[]).includes(styleRaw) ? (styleRaw as FigureStyle) : undefined;
  return {
    caption: oneLine(header.caption ?? ''),
    why: oneLine(header.why ?? ''),
    fallback: oneLine(header.fallback ?? '') || undefined,
    style,
    aspect,
    items: items.map(oneLine).filter((item) => item.length > 0),
  };
}

/** 找出正文里所有顶层图位，按出现顺序返回。残缺图位不抛错，问题记在 `problems` 里。 */
export function parseFigureSlots(markdown: string): FigureSlot[] {
  if (!markdown.includes(FIGURE_FENCE_LANG)) return [];
  const tree = parser.parse(markdown) as MdastRoot;
  const slots: FigureSlot[] = [];
  for (const node of tree.children) {
    if (node.type !== 'code' || (node as MdastCode).lang !== FIGURE_FENCE_LANG) continue;
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) continue;
    const parsed = parseBody((node as MdastCode).value);
    const problems: FigureSlotProblem[] = [];
    // 没有闭合的围栏会一直延伸到文末，把后面的正文都当成规格。
    if (!isClosedFence(markdown.slice(start, end))) problems.push('unclosed');
    if (!parsed.caption) problems.push('missing-caption');
    if (parsed.items.length === 0) problems.push('no-items');
    if (parsed.items.join('\n').length > FIGURE_SPEC_MAX_CHARS) problems.push('spec-too-long');
    slots.push({ start, end, ...parsed, problems });
  }
  return slots;
}

const RASTER_IMAGE_RE = /!\[[^\]]*\]\([^)\s]+[^)]*\)/g;

/** 正文里已有的 Markdown 位图数：每页位图上限把旧图与新图一起算。 */
export function countRasterImages(markdown: string): number {
  return markdown.match(RASTER_IMAGE_RE)?.length ?? 0;
}

function isClosedFence(block: string): boolean {
  const lines = block.split(/\r?\n/);
  if (lines.length < 2) return false;
  const open = /^(`{3,}|~{3,})/.exec(lines[0].trim());
  const last = lines[lines.length - 1].trim();
  return open !== null && last.startsWith(open[1][0].repeat(open[1].length)) && /^(`{3,}|~{3,})$/.test(last);
}

/**
 * 某个图位退化时的替换文本。未闭合的图位保留原文、只把语言标记换成 `text`——
 * 那段内容到底哪里是规格哪里是正文已无法判断，压平成 bullet 会把后面的标题与正文毁掉。
 */
export function figureFallbackText(markdown: string, slot: FigureSlot, format: 'current' | 'legacy' = 'current'): string {
  if (slot.problems.includes('unclosed')) {
    return markdown.slice(slot.start, slot.end).replace(/^(\s*(?:`{3,}|~{3,})\s*)figure\b/, '$1text');
  }
  return renderFigureFallback(slot, format);
}

/** 镜像 `image-insert-service.ts::escapeMarkdownAlt`：alt 里的 `]` 会提前结束图片语法。 */
function escapeAlt(text: string): string {
  return oneLine(text).replaceAll('\\', '\\\\').replaceAll(']', '\\]');
}

function calloutHead(caption: string): string {
  const title = oneLine(caption);
  return title ? `> [!diagram] 📊 ${title}` : '> [!diagram] 📊';
}

/** 生成并通过核查后的形态：callout 标题与图片 alt 都用图注。 */
export function renderFigureImage(slot: Pick<FigureSlot, 'caption'>, url: string): string {
  return [calloutHead(slot.caption), `> ![${escapeAlt(slot.caption)}](${url})`].join('\n');
}

/** 无图时优先展示独立说明。旧图位缺说明才用图注，保留旧格式仅用于核对历史断点。 */
export function renderFigureFallback(
  slot: Pick<FigureSlot, 'caption' | 'fallback'>,
  format: 'current' | 'legacy' = 'current',
): string {
  const caption = oneLine(slot.caption);
  const fallback = oneLine(slot.fallback ?? '');
  if (!caption && !fallback) return '';
  if (fallback && format === 'current') return `${calloutHead('')}\n> ${fallback}`;
  const head = calloutHead(caption);
  return fallback && fallback !== caption ? `${head}\n> ${fallback}` : head;
}

/** 按位置把图位换成给定文本；没给替换文本的图位保持原样，其余内容逐字节不变。 */
export function replaceFigureSlots(
  markdown: string,
  replacements: ReadonlyArray<{ slot: Pick<FigureSlot, 'start' | 'end'>; text: string }>,
): string {
  let out = markdown;
  // 从后往前换，前面的 offset 不受影响。
  for (const { slot, text } of [...replacements].sort((a, b) => b.slot.start - a.slot.start)) {
    let before = out.slice(0, slot.start);
    let after = out.slice(slot.end);
    // callout 是引用块：前后紧贴的正文行会被 CommonMark 当成惰性续行并进去。
    // 替换文本前后各保证一个空行（已有就不补）。
    if (text !== '') {
      if (before !== '' && !before.endsWith('\n\n')) before += before.endsWith('\n') ? '\n' : '\n\n';
      if (after !== '' && !after.startsWith('\n\n')) {
        after = after.startsWith('\n') ? (after.length > 1 ? `\n${after}` : after) : `\n\n${after}`;
      }
    }
    out = before + text + after;
  }
  return out;
}

/** 把所有图位换成文字说明。落库前的兜底用：原始的图位块不得进入 vault。 */
export function degradeAllFigureSlots(markdown: string): { content: string; degraded: number } {
  const slots = parseFigureSlots(markdown);
  if (slots.length === 0) return { content: markdown, degraded: 0 };
  return {
    content: replaceFigureSlots(markdown, slots.map((slot) => ({ slot, text: figureFallbackText(markdown, slot) }))),
    degraded: slots.length,
  };
}
