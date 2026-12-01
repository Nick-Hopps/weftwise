/**
 * 页面里指向 `/api/assets/` 的图片行的确定性还原。
 *
 * enricher 与核查步骤会整页重写正文，skill 要求逐字保留，但实测模型会把
 * `> ![图注](/api/assets/…)` 改成裸的 `> [/api/assets/…]`，也可能整行删掉——图已经生成并
 * 通过核查，页面上却不显示。这里以步骤的输入正文为基准，把改坏的行换回、把删掉的块插回。
 * 纯函数、零 I/O；合规内容逐字节不变、幂等。设计稿见
 * `docs/specs/2026-12-02-asset-image-line-guard.md`。
 */

const IMAGE_RE = /!\[(?:\\.|[^\]\\])*\]\((\/api\/assets\/[^)\s]+)\)/g;
const CALLOUT_HEAD_RE = /^>\s*\[![\w-]+\]/;
const HEADING_RE = /^(#{1,6})\s/;
const FENCE_RE = /^(?:>\s*)*(```|~~~)/;

export interface AssetImageBlock {
  url: string;
  /** 图片所在行的原文。 */
  imageLine: string;
  /** 图片行在 callout 里且紧邻上一行是 callout 标题时，那一行的原文。 */
  headLine: string | undefined;
  /** 块之前最近的非空行，用来在产物里找回原位置。 */
  anchorLine: string | undefined;
  /** 所在小节的标题行。 */
  sectionLine: string | undefined;
}

/** 不当正文看待的行：frontmatter 与围栏代码块（围栏行本身也算）。 */
function hiddenMask(lines: readonly string[]): boolean[] {
  const mask: boolean[] = [];
  let frontmatterEnd = -1;
  if (lines[0] === '---') {
    for (let i = 1; i < lines.length; i += 1) {
      if (lines[i] === '---') {
        frontmatterEnd = i;
        break;
      }
    }
  }
  let open: string | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    if (i <= frontmatterEnd) {
      mask.push(true);
      continue;
    }
    const fence = lines[i].match(FENCE_RE)?.[1] ?? null;
    if (open) {
      mask.push(true);
      if (fence === open) open = null;
    } else if (fence) {
      mask.push(true);
      open = fence;
    } else {
      mask.push(false);
    }
  }
  return mask;
}

function imageUrlsIn(line: string): string[] {
  return [...line.matchAll(IMAGE_RE)].map((match) => match[1]);
}

const isBlank = (line: string | undefined): boolean => line === undefined || line.trim() === '';

/** 只有结构、没有内容的行（空引用行、表格分隔行、分隔线）：到处重复，不能拿来定位。 */
function isStructural(line: string): boolean {
  const inner = line.replace(/^(?:>\s?)+/, '').trim();
  return inner === '' || /^[\s|:-]+$/.test(inner) || /^([-*_])(?:\s*\1){2,}$/.test(inner);
}

export function findAssetImageBlocks(markdown: string): AssetImageBlock[] {
  const lines = markdown.split('\n');
  const hidden = hiddenMask(lines);
  const blocks: AssetImageBlock[] = [];
  let sectionLine: string | undefined;
  for (let i = 0; i < lines.length; i += 1) {
    if (hidden[i]) continue;
    const line = lines[i];
    if (HEADING_RE.test(line)) sectionLine = line;
    const urls = imageUrlsIn(line);
    if (urls.length === 0) continue;
    const hasHead = i > 0 && !hidden[i - 1] && line.startsWith('>') && CALLOUT_HEAD_RE.test(lines[i - 1]);
    let anchorLine: string | undefined;
    for (let j = hasHead ? i - 2 : i - 1; j >= 0; j -= 1) {
      if (hidden[j]) break;
      if (!isBlank(lines[j]) && !isStructural(lines[j])) {
        anchorLine = lines[j];
        break;
      }
    }
    for (const url of urls) {
      blocks.push({ url, imageLine: line, headLine: hasHead ? lines[i - 1] : undefined, anchorLine, sectionLine });
    }
  }
  return blocks;
}

function insertBlock(lines: string[], at: number, block: string[]): void {
  const padded = [...block];
  if (at > 0 && !isBlank(lines[at - 1])) padded.unshift('');
  if (at < lines.length && !isBlank(lines[at])) padded.push('');
  lines.splice(at, 0, ...padded);
}

/** 小节末尾的插入位置：下一个同级或更高级标题之前，跳过小节尾部的空行。 */
function endOfSection(lines: readonly string[], hidden: readonly boolean[], headingIndex: number): number {
  const level = lines[headingIndex].match(HEADING_RE)?.[1].length ?? 6;
  let end = lines.length;
  for (let i = headingIndex + 1; i < lines.length; i += 1) {
    if (hidden[i]) continue;
    const match = lines[i].match(HEADING_RE);
    if (match && match[1].length <= level) {
      end = i;
      break;
    }
  }
  while (end > headingIndex + 1 && isBlank(lines[end - 1])) end -= 1;
  return end;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 这一行是不是「图片行被改写后的残骸」：去掉引用标记后，除了地址只剩括号、感叹号与一段
 * 方括号文字（`[url]`、`[图](url)`、`<url>`、裸地址）。地址出现在一段正文、表格单元格里的
 * 不算——那是别的内容，整行替换会把它删掉。
 */
function isMangledImageLine(line: string, url: string): boolean {
  const inner = line.replace(/^(?:>\s?)+/, '').trim();
  const at = inner.search(new RegExp(`${escapeRegExp(url)}(?![\\w.%-])`));
  if (at < 0) return false;
  const before = inner.slice(0, at);
  const after = inner.slice(at + url.length);
  return /^!?(?:\[[^\]|]*\])?[\[(<]?$/.test(before) && /^[\])>]?$/.test(after);
}

export function restoreAssetImageLines(
  baseline: string,
  output: string,
): { content: string; repaired: string[]; reinserted: string[] } {
  const blocks = findAssetImageBlocks(baseline);
  const repaired: string[] = [];
  const reinserted: string[] = [];
  if (blocks.length === 0) return { content: output, repaired, reinserted };

  const lines = output.split('\n');
  for (const block of blocks) {
    const hidden = hiddenMask(lines);
    const visible = (i: number): boolean => !hidden[i];
    if (lines.some((line, i) => visible(i) && imageUrlsIn(line).includes(block.url))) continue;

    const mangled = lines.findIndex((line, i) => visible(i) && isMangledImageLine(line, block.url));
    if (mangled >= 0) {
      lines[mangled] = block.imageLine;
      repaired.push(block.url);
      continue;
    }

    reinserted.push(block.url);
    /** 在产物正文里恰好出现一次的那一行的下标；不出现或出现多次都不可靠，返回 -1。 */
    const uniqueIndex = (target: string | undefined): number => {
      if (target === undefined) return -1;
      let found = -1;
      for (let i = 0; i < lines.length; i += 1) {
        if (!visible(i) || lines[i] !== target) continue;
        if (found >= 0) return -1;
        found = i;
      }
      return found;
    };

    const head = uniqueIndex(block.headLine);
    if (head >= 0) {
      lines.splice(head + 1, 0, block.imageLine);
      continue;
    }
    const whole = block.headLine ? [block.headLine, block.imageLine] : [block.imageLine];
    const anchor = uniqueIndex(block.anchorLine);
    if (anchor >= 0) {
      // 插到定位行所在的那个块之后，不拆开它（定位行可能在 callout、表格或段落中间）。
      let at = anchor + 1;
      while (at < lines.length && visible(at) && !isBlank(lines[at]) && !HEADING_RE.test(lines[at])) at += 1;
      insertBlock(lines, at, whole);
      continue;
    }
    const section = uniqueIndex(block.sectionLine);
    if (section >= 0) {
      insertBlock(lines, endOfSection(lines, hidden, section), whole);
      continue;
    }
    let end = lines.length;
    while (end > 0 && isBlank(lines[end - 1])) end -= 1;
    insertBlock(lines, end, whole);
  }
  if (repaired.length === 0 && reinserted.length === 0) return { content: output, repaired, reinserted };
  return { content: lines.join('\n'), repaired, reinserted };
}
