import { selectionVersion } from '../reading-path/body-version';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { Root } from 'mdast';
import type {
  PersistedMarkdownBlockAnchor,
  SelectionAnchorInput,
} from '@/lib/contracts';

const CONTEXT_CHARS = 160;

interface BlockRange {
  start: number;
  end: number;
}

function topLevelBlocks(body: string): BlockRange[] {
  const tree = unified().use(remarkParse).use(remarkGfm).use(remarkMath).parse(body) as Root;
  return tree.children.flatMap((node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    return start === undefined || end === undefined || end <= start ? [] : [{ start, end }];
  });
}

function isCompleteBlockRange(blocks: readonly BlockRange[], start: number, end: number): boolean {
  const startIndex = blocks.findIndex((block) => block.start === start);
  const endIndex = blocks.findIndex((block) => block.end === end);
  return startIndex >= 0 && endIndex >= startIndex;
}

export function createMarkdownBlockAnchor(
  body: string,
  input: SelectionAnchorInput,
  /** 已算好的顶层块（可选）：调用方若刚解析过就传进来，避免重复解析整篇。 */
  precomputedBlocks?: readonly BlockRange[],
): PersistedMarkdownBlockAnchor {
  // 配图审批可能晚于提问发生，创建写入锚点时必须再次核对真正读取的正文。
  if (input.sourceVersion && input.sourceVersion !== selectionVersion(body)) {
    throw new Error('The selected page has changed. Select the passage again.');
  }
  const quote = input.quote.trim();
  if (!quote) throw new Error('Selection quote is required.');
  if (
    !Number.isSafeInteger(input.blockStart)
    || !Number.isSafeInteger(input.blockEnd)
    || input.blockStart < 0
    || input.blockEnd > body.length
    || input.blockEnd <= input.blockStart
    || !isCompleteBlockRange(precomputedBlocks ?? topLevelBlocks(body), input.blockStart, input.blockEnd)
  ) {
    throw new Error('Selection must align to a complete Markdown block boundary.');
  }
  return {
    start: input.blockStart,
    end: input.blockEnd,
    markdown: body.slice(input.blockStart, input.blockEnd),
    prefix: body.slice(Math.max(0, input.blockStart - CONTEXT_CHARS), input.blockStart),
    suffix: body.slice(input.blockEnd, input.blockEnd + CONTEXT_CHARS),
    quote,
    section: input.section?.trim() || null,
  };
}

/**
 * 选区必须恰好等于**单个**顶层块时的锚点构造（高亮用）。块内坐标
 * （quote + occurrence）以一个块的渲染文本为基准，跨块选区无从表达，
 * 故在入口就拒掉（spec D2）。与 `createMarkdownBlockAnchor` 共用一次
 * Markdown 解析——同一请求里解析两遍长页有实际成本。
 */
export function createSingleBlockAnchor(
  body: string,
  input: SelectionAnchorInput,
): PersistedMarkdownBlockAnchor {
  const blocks = topLevelBlocks(body);
  if (!blocks.some((block) => block.start === input.blockStart && block.end === input.blockEnd)) {
    throw new Error('Selection must fall within a single Markdown block.');
  }
  return createMarkdownBlockAnchor(body, input, blocks);
}

function contextMatches(body: string, candidate: BlockRange, anchor: PersistedMarkdownBlockAnchor): boolean {
  const prefix = body.slice(Math.max(0, candidate.start - anchor.prefix.length), candidate.start);
  const suffix = body.slice(candidate.end, candidate.end + anchor.suffix.length);
  return prefix === anchor.prefix && suffix === anchor.suffix;
}

export function resolveMarkdownBlockAnchor(
  body: string,
  anchor: PersistedMarkdownBlockAnchor,
): BlockRange {
  const blocks = topLevelBlocks(body);
  if (
    body.slice(anchor.start, anchor.end) === anchor.markdown
    && isCompleteBlockRange(blocks, anchor.start, anchor.end)
  ) {
    return { start: anchor.start, end: anchor.end };
  }

  const candidates: BlockRange[] = [];
  let from = 0;
  while (from <= body.length - anchor.markdown.length) {
    const start = body.indexOf(anchor.markdown, from);
    if (start < 0) break;
    const end = start + anchor.markdown.length;
    if (isCompleteBlockRange(blocks, start, end)) candidates.push({ start, end });
    from = start + 1;
  }
  if (candidates.length === 1) return candidates[0];
  const contextual = candidates.filter((candidate) => contextMatches(body, candidate, anchor));
  if (contextual.length === 1) return contextual[0];
  throw new Error('Selected Markdown block can no longer be resolved to one unique location.');
}
