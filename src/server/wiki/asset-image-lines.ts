/**
 * 页面里指向 `/api/assets/` 的图片行的确定性还原。
 *
 * 增量写作、增强或核查可能损坏图片。实测模型会把
 * `> ![图注](/api/assets/…)` 改成裸的 `> [/api/assets/…]`，也可能整行删掉——图已经生成并
 * 通过核查，页面上却不显示。增强和核查会把改坏的行换回、把删掉的块插回。增量写作只修同址残行。
 * 纯函数、零 I/O；合规内容逐字节不变、幂等。设计稿见
 * `docs/specs/2026-12-02-asset-image-line-guard.md`。
 */

import type { Definition, Image, ImageReference, Link, LinkReference, Root, RootContent } from 'mdast';
import { createArticleParser, visibleText } from '@/lib/article-toc';
import { normalizeMathDelimiters } from '@/lib/math-delimiters';
import { markdownVisibility } from './markdown-visibility';

const parser = createArticleParser(true);
const CALLOUT_HEAD_RE = /^>\s*\[![\w-]+\]/;
const HEADING_RE = /^(#{1,6})\s/;

export interface AssetImageBlock {
  url: string;
  /** 图片所在行。引用式图片转成不依赖定义的行内形式。 */
  imageLine: string;
  /** 图片行在 callout 里且紧邻上一行是 callout 标题时，那一行的原文。 */
  headLine: string | undefined;
  /** 块之前最近的非空行，用来在产物里找回原位置。 */
  anchorLine: string | undefined;
  /** 所在小节的标题行。 */
  sectionLine: string | undefined;
}

interface QuizPosition { key: string; answer: boolean; divider: number; prefix: string }
interface MissingBlock extends AssetImageBlock { quiz?: QuizPosition; headHasImage?: boolean }
interface AssetLine { url: string; alt: string; imageLine: string; image: string; standalone: boolean; quiz?: QuizPosition }
type AssetScan = ReturnType<typeof scanAssets>;

/** 先保留原位图片，再处理搬动或修改过的图片。不能让旧稿的独立图片先占用表格里的同一张图。 */
function unmatchedImages(source: AssetScan, current: AssetScan) {
  const present = new Set([...current.imageLines.values()].flat());
  const remaining = new Set([...source.imageLines.values()].flat());
  const match = (key: (image: AssetLine) => string | undefined) => {
    if (!present.size || !remaining.size) return;
    const groups = Map.groupBy(present, key);
    for (const image of remaining) {
      const name = key(image);
      const found = name && groups.get(name)?.pop();
      if (!found) continue;
      present.delete(found);
      remaining.delete(image);
    }
  };
  match(item => JSON.stringify([item.url, item.alt, item.imageLine.trim(), item.quiz?.key]));
  match(item => item.quiz && JSON.stringify([item.url, item.quiz.key, item.alt]));
  match(item => JSON.stringify([item.url, item.alt, item.standalone, item.quiz?.key]));
  // 行内图注改动后，可以由保留下来的正文或表格定位。独立图片没有上下文，仍按地址总数限制。
  const region = (item: AssetLine) => JSON.stringify([item.url, item.quiz?.key]);
  match(item => item.standalone ? undefined : JSON.stringify([region(item), item.imageLine.replace(item.image, '').trim()]));
  match(item => item.standalone ? undefined : region(item));
  // 同址的独立图改了图注时先按题外、题干、答案抵扣。只在确有题图待补时使用这个额外线索。
  const quizUrls = new Set([...remaining].filter(item => item.quiz).map(item => item.url));
  if (quizUrls.size) match(item => quizUrls.has(item.url) ? region(item) : undefined);
  match(item => JSON.stringify([item.url, item.alt]));
  return remaining;
}

const isBlank = (line: string | undefined): boolean => line === undefined || line.trim() === '';

/** 只有结构、没有内容的行（空引用行、表格分隔行、分隔线）：到处重复，不能拿来定位。 */
function isStructural(line: string): boolean {
  const inner = line.replace(/^(?:>\s?)+/, '').trim();
  return inner === '' || /^[\s|:-]+$/.test(inner) || /^([-*_])(?:\s*\1){2,}$/.test(inner);
}

/** 公式重排后可能留下单独的 CR。按 Markdown 解析器的行号扫描，原稿行尾保持不动。 */
function writtenMarkdown(markdown: string): string {
  const text = /\$\$|\\[([]/.test(markdown) ? normalizeMathDelimiters(markdown) : markdown;
  return text.replace(/\r(?!\n)/g, '\n');
}

export function findAssetImageBlocks(markdown: string): AssetImageBlock[] {
  return markdown.includes('/api/assets/') ? imageBlocks(scanAssets(writtenMarkdown(markdown))) : [];
}

function imageBlocks({ lines, hidden, imageLines }: AssetScan, missing?: Set<AssetLine>): MissingBlock[] {
  const blocks: MissingBlock[] = [];
  let sectionLine: string | undefined;
  for (let i = 0; i < lines.length; i += 1) {
    // 图片和行内 HTML（如 <br>）可能共用一行。块级代码、注释内部不会有图片节点。
    if (hidden[i] && !imageLines.has(i)) continue;
    const line = lines[i];
    if (HEADING_RE.test(line)) sectionLine = line;
    const images = imageLines.get(i);
    if (!images) continue;
    const hasHead = i > 0 && !hidden[i - 1] && line.startsWith('>') && CALLOUT_HEAD_RE.test(lines[i - 1]);
    let anchorLine: string | undefined;
    for (let j = hasHead ? i - 2 : i - 1; j >= 0; j -= 1) {
      if (hidden[j]) break;
      if (!isBlank(lines[j]) && !isStructural(lines[j])) {
        anchorLine = lines[j];
        break;
      }
    }
    for (const entry of images) {
      if (missing && !missing.has(entry)) continue;
      const { url } = entry;
      // 独立图行（含行尾 HTML）保留原样。正文或表格里的图只补节点，不能恢复被改写的旧内容。
      const inner = standaloneLine(entry.imageLine);
      const suffix = inner.slice(entry.image.length).trim();
      const decorated = hidden[i] && images.length === 1 && inner.startsWith(entry.image)
        && (/^(?:<[^<>]+>\s*)+$/.test(suffix) || /^<([a-z][\w-]*)\b[^>]*>[^<>]*<\/\1>$/i.test(suffix));
      const imageLine = missing && inner !== entry.image && !decorated
        ? (line.match(/^(?: {0,3}>[ \t]?)+/)?.[0] ?? '') + entry.image
        : entry.imageLine;
      blocks.push({ url, imageLine, headLine: hasHead ? lines[i - 1] : undefined, anchorLine, sectionLine,
        ...(missing && hasHead && imageLines.has(i - 1) ? { headHasImage: true } : {}),
        ...(missing && entry.quiz ? { quiz: entry.quiz } : {}) });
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

interface ImageRestoration { content: string; repaired: string[]; reinserted: string[]; keptDraft?: true }

export function restoreAssetImageLines(
  baseline: string,
  output: string,
  mode: 'restore' | 'repair-only' = 'restore',
): ImageRestoration {
  const unchanged = { content: output, repaired: [], reinserted: [] };
  if (baseline === output || !baseline.includes('/api/assets/')) return unchanged;
  const lines = output.split(/\n|\r(?!\n)/);
  // 增量允许换图和删图。没有独立残行时无需解析两篇长文。
  if (mode === 'repair-only' && !lines.some(line => {
    if (!line.includes('/api/assets/')) return false;
    const text = standaloneLine(line);
    return /^(?:[\[</]|(?:[-+*]|\d{1,9}[.)])[ \t])/.test(text) || (text.startsWith('![') && !text.endsWith(')'));
  })) return unchanged;
  // 原生公式内的图片和残行在写入时会变成公式内容。只采纳写入后仍能成立的修复，
  // 保留原稿中的定界符、换行和行号，避免改变增量写作的其他正文与断点。
  const source = writtenMarkdown(baseline);
  const target = writtenMarkdown(output);
  if (source === baseline && target === output) return restoreMarkdown(baseline, output, lines, mode);
  const visible = restoreMarkdown(source, target, target.split('\n'), mode);
  const fallback: ImageRestoration = mode === 'repair-only' ? unchanged
    : { content: baseline, repaired: [], reinserted: [], keptDraft: true };
  if (visible.keptDraft) return fallback;
  if (!visible.repaired.length && !visible.reinserted.length) return unchanged;
  if (!/\r(?!\n)/.test(baseline) && !/\r(?!\n)/.test(output)) {
    const raw = restoreMarkdown(baseline, output, lines, mode);
    if (!raw.keptDraft && writtenMarkdown(raw.content) === visible.content) return { ...visible, content: raw.content };
  }
  if (visible.reinserted.length) return fallback;
  // 同址残行可能同时在公式内外。公式重排会增减空行，按含地址的行依次对应，
  // 只替换未被归一改写的原行，并验证整篇写入结果完全相同。
  const fixed = visible.content.split(/\r?\n/);
  const rows = target.split(/\r?\n/).flatMap((line, i) => line.includes('/api/assets/') ? [{ line, i }] : []);
  let index = 0;
  const content = output.replace(/[^\r\n]+/g, line => {
    if (!line.includes('/api/assets/')) return line;
    const row = rows[index++];
    return row?.line === line ? fixed[row.i] : line;
  });
  return writtenMarkdown(content) === visible.content ? { ...visible, content } : fallback;
}

function restoreMarkdown(baseline: string, output: string, lines: string[], mode: 'restore' | 'repair-only'): ImageRestoration {
  const unchanged = { content: output, repaired: [], reinserted: [] };
  const source = scanAssets(baseline);
  if (!source.imageLines.size) return unchanged;
  let current: AssetScan | undefined = scanAssets(output, lines);
  const missing = unmatchedImages(source, current);
  if (mode === 'repair-only') {
    for (const image of missing) if (!image.standalone) missing.delete(image);
  }
  if (!missing.size) return unchanged;

  const blocks: MissingBlock[] = [];
  // 只有原题和新题一一对应，才有把握把题图放回原来的一侧。
  const ambiguous = (scan: AssetScan, position: QuizPosition) =>
    scan.quizPositions.filter(item => item.key === position.key).length !== 1;
  for (const block of imageBlocks(source, missing)) {
    if ((current.counts.get(block.url) ?? 0) >= (source.counts.get(block.url) ?? 0)) continue;
    if (block.quiz && (ambiguous(source, block.quiz) || ambiguous(current, block.quiz))) {
      if (mode === 'restore') return { content: baseline, repaired: [], reinserted: [], keptDraft: true };
      continue;
    }
    blocks.push(block);
  }
  const fixed = repairMangledLines(source, current, blocks, mode);
  const initialCounts = current.counts;
  const repaired = [...fixed].map(block => block.url);
  const reinserted: string[] = [];
  if (mode === 'repair-only') return { content: fixed.size ? lines.join('\n') : output, repaired, reinserted };

  // 增强和核查还需找回整块消失的图片。在修复或插回后刷新节点位置。
  if (fixed.size) current = undefined;
  const addedAnswers = new Map<string, number>();
  for (const block of blocks) {
    if (fixed.has(block)) continue;
    current ??= scanAssets(lines.join('\n'), lines);
    if ((current.counts.get(block.url) ?? 0) >= (source.counts.get(block.url) ?? 0)) continue;
    const { hidden, blockEnds, quizPositions } = current;
    const visible = (i: number): boolean => !hidden[i];
    current = undefined;
    reinserted.push(block.url);
    if (block.quiz) {
      const { key } = block.quiz;
      const target = quizPositions.find(item => item.key === key);
      if (!target?.prefix.includes('>')) return { content: baseline, repaired: [], reinserted: [], keptDraft: true };
      const added = addedAnswers.get(target.key) ?? 0;
      const cr = lines[target.divider - 1].endsWith('\r') ? '\r' : '';
      const image = target.prefix + standaloneLine(block.imageLine) + cr;
      if (target.answer) {
        lines.splice(target.divider + added, 0, image);
        addedAnswers.set(target.key, added + 1);
      } else {
        // 图片后留一行空引用，防止紧邻的 --- 被解析成 Setext 标题。
        lines.splice(target.divider - 1, 0, image, target.prefix.trimEnd() + cr);
      }
      continue;
    }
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

    // 整块插入点在顶层。旧列表的缩进在这里会变成代码，原有引用层级仍要保留。
    const image = block.imageLine.replace(/^[ \t>]+/, prefix => '> '.repeat(prefix.split('>').length - 1));
    const head = uniqueIndex(block.headLine);
    if (head >= 0) {
      lines.splice(head + 1, 0, image);
      continue;
    }
    // 含图标题仍能用来定位。整行丢失时，标题里的每张图已单独配对，不再随下一张图复制。
    const whole = block.headLine && !block.headHasImage ? [block.headLine, image] : [image];
    const anchor = uniqueIndex(block.anchorLine);
    if (anchor >= 0 && blockEnds[anchor] !== undefined) {
      // 行内 HTML、嵌套围栏和列表空行都不能把所在的表格、题框或列表截断。
      insertBlock(lines, blockEnds[anchor], whole);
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
  const content = lines.join('\n');
  if (reinserted.length) {
    // 围栏可能吞图，带图的旧内容也可能引入额外图片。逐个地址核对补入前后的准确数量。
    const restored = scanAssets(content, lines);
    const expected = new Map(initialCounts);
    for (const url of [...repaired, ...reinserted]) expected.set(url, (expected.get(url) ?? 0) + 1);
    if (expected.size !== restored.counts.size || [...expected].some(([url, n]) => restored.counts.get(url) !== n)) {
      return { content: baseline, repaired: [], reinserted: [], keptDraft: true };
    }
  }
  return { content, repaired, reinserted };
}

/** 代码由段落节点排除。列表正文也可以缩进四格以上，只去掉容器前缀和行尾。 */
function standaloneLine(line: string): string {
  return line.replace(/^(?:[ \t]*>)+/, '').trim();
}

const isLink = (line: string) => line.startsWith('[') && line.endsWith(')');

/** 缺少右括号的独立图片行。图注非空时可直接匹配原图，不必猜测同址图片的顺序。 */
function unfinishedImage(line: string) {
  return !line.endsWith(')') && /^!\[.*\]\(\/api\/assets\/\S+$/.test(line);
}

/** 裸路径先占缺图名额。还缺图时按图注明确匹配缺感叹号的链接，再把剩余原图分给裸路径。 */
function repairMangledLines(
  source: AssetScan, current: AssetScan, blocks: MissingBlock[], mode: 'restore' | 'repair-only',
) {
  const previous = new Set(source.standalone.values());
  const previousLinks = new Set(source.links.values());
  const candidates = [...current.standalone].filter(([i, text]) => !current.imageLines.has(i)
    && !previous.has(text) && !previousLinks.has(current.links.get(text) ?? ''));
  const fixed = new Set<AssetImageBlock>();
  // 同一题同一侧原本就有该图时，修完后多出的残行不能继续占用题外图片。
  const quizImages = new Set([...source.imageLines.values()].flat().filter(item => item.quiz)
    .map(item => JSON.stringify([item.url, item.quiz?.key])));
  for (const [url, group] of Map.groupBy(blocks, block => block.url)) {
    let slots = Math.min(group.length, (source.counts.get(url) ?? 0) - (current.counts.get(url) ?? 0));
    if (slots <= 0) continue;
    const region = (i: number) => {
      const key = current.quizAt.get(i)?.key;
      return key && quizImages.has(JSON.stringify([url, key])) ? key : undefined;
    };
    const eligible = (i: number) => {
      const key = region(i);
      return group.filter(block => block.quiz?.key === key);
    };
    const paths = candidates.filter(([i, text]) => eligible(i).length && !isLink(text) && (mode === 'restore'
      ? isMangledImageLine(text, url)
      : text === url || text === '[' + url + ']' || text === '<' + url + '>'
        || text === '![' + url + ']' || text === '![](' + url
        || (unfinishedImage(text) && group.some(block => standaloneLine(block.imageLine) === text + ')'))));
    const replace = (i: number, text: string, index: number) => {
      const [block] = group.splice(index, 1);
      // 引用层级、列表缩进和行尾都属于新稿，不能用旧图所在行的格式拆开题框。
      current.lines[i] = current.lines[i].replace(text, () => standaloneLine(block.imageLine));
      fixed.add(block);
      slots--;
    };
    const pending: typeof paths = [];
    for (const [i, text] of paths) {
      if (slots <= 0) break;
      const match = unfinishedImage(text) && eligible(i).find(block => standaloneLine(block.imageLine) === text + ')');
      if (match) replace(i, text, group.indexOf(match));
      else pending.push([i, text]);
    }
    // 按实际可分配的缺口预留裸路径。题内外各一张时，两个题外残行只能预留一张。
    const byRegion = Map.groupBy(pending, ([i]) => region(i));
    let reserved = 0;
    for (const paths of byRegion.values()) reserved += Math.min(paths.length, eligible(paths[0][0]).length);
    for (const [i, text] of candidates) {
      if (slots <= reserved) break;
      if (!isLink(text)) continue;
      const matches = eligible(i);
      if (matches.length <= (byRegion.get(region(i))?.length ?? 0)) continue;
      const match = matches.find(block => standaloneLine(block.imageLine) === '!' + text);
      if (match) replace(i, text, group.indexOf(match));
    }
    // 增量写作不能猜图注。增强和核查沿用旧稿顺序，原本就要求补齐全部原图。
    for (const [i, text] of pending) {
      if (slots <= 0) break;
      const matches = eligible(i);
      if (mode === 'repair-only' && new Set(matches.map(block => standaloneLine(block.imageLine))).size > 1) continue;
      if (matches.length) replace(i, text, group.indexOf(matches[0]));
    }
  }
  return fixed;
}

function inlineReference(raw: string, node: ImageReference, definition: Definition) {
  const label = node.referenceType === 'shortcut' ? raw : raw.slice(0, raw.lastIndexOf('][') + 1);
  const { url, title } = definition;
  const target = /[()\s]/.test(url) ? '<' + url + '>' : url;
  return label + '(' + target + (title ? ' ' + JSON.stringify(title) : '') + ')';
}

/** 阅读页忽略原始 HTML 节点。只在比较下载链接时跳过这些节点，行内代码中的标签仍是文字。 */
function linkLabel(node: RootContent): string {
  if (node.type === 'html') return '';
  return 'children' in node ? node.children.map(linkLabel).join('') : visibleText(node);
}

/** 题干文字用于匹配原题，图片、引用式图片及其独占行残迹本身不参与定位。 */
function quizText(node: RootContent): string {
  if (node.type === 'image' || node.type === 'imageReference') return '';
  if (node.type === 'link' && node.url.startsWith('/api/assets/')) return '';
  if ('children' in node) return node.children.map(quizText).join('');
  return visibleText(node).split('\n').filter(line =>
    !unfinishedImage(line.trim()) && !/^[ \t]*!?\[?<?\/api\/assets\/\S+/.test(line)).join('');
}

/** 两种还原模式都用阅读页的解析器。真实图片按节点识别，残行只从普通段落的直接子节点中取。 */
function scanAssets(markdown: string, lines = markdown.split('\n')) {
  const hidden = new Array<boolean>(lines.length).fill(false);
  const imageLines = new Map<number, AssetLine[]>();
  const standalone = new Map<number, string>();
  const counts = new Map<string, number>();
  const tree = parser.parse(markdown);
  const { hidden: skipped, definitions } = markdownVisibility(tree, markdown);
  const quizPositions: QuizPosition[] = [];
  const quizAt = new Map<number, QuizPosition>();
  const links = new Map<string, string>();
  const assets: (Image | ImageReference | Link | LinkReference)[] = [];
  const visit = (node: Root | RootContent) => {
    if (skipped.has(node)) return;
    const position = node.position;
    if (position && node.type === 'blockquote') {
      const first = node.children[0];
      const head = first?.type === 'paragraph' ? first.children[0] : undefined;
      const split = node.children.findIndex(child => child.type === 'thematicBreak');
      const divider = node.children[split]?.position;
      if (head?.type === 'text' && /^\[!quiz\]/i.test(head.value) && divider) {
        // 与阅读页一致，只有第一个分隔符之后的内容属于答案。
        const question = node.children.slice(0, split).map(quizText).join('').replace(/\s+/g, '');
        const prefix = lines[divider.start.line - 1].slice(0, divider.start.column - 1);
        for (const answer of [false, true]) {
          const side = { key: JSON.stringify([question, answer]), prefix, divider: divider.end.line, answer };
          quizPositions.push(side);
          const firstLine = answer ? divider.end.line : position.start.line - 1;
          const endLine = answer ? position.end.line : divider.start.line - 1;
          for (let i = firstLine; i < endLine; i++) quizAt.set(i, side);
        }
      }
    }
    if (position && ['yaml', 'code', 'html', 'math'].includes(node.type)) {
      hidden.fill(true, position.start.line - 1, position.end.line);
    }
    if (node.type === 'image' || node.type === 'imageReference'
      || node.type === 'link' || node.type === 'linkReference') assets.push(node);
    if (node.type === 'paragraph') {
      // 首个子节点的位置已跳过列表标记和任务勾选框，续行仍按实际的引用层级和缩进识别。
      const first = node.children[0]?.position?.start;
      for (const child of node.children) {
        if (!child.position || !['text', 'link', 'image', 'imageReference'].includes(child.type)) continue;
        const { start, end } = child.position;
        for (let i = start.line - 1; i < end.line; i++) {
          if (!lines[i] || (child.type !== 'imageReference' && !lines[i].includes('/api/assets/'))) continue;
          const inner = first && i === first.line - 1
            ? lines[i].slice(first.column - 1).trimEnd() : standaloneLine(lines[i]);
          if (!inner) continue;
          // 节点终点不包含在内。上一行的换行符可能恰好结束在下一行第 1 列。
          const column = lines[i].indexOf(inner) + 1;
          if (i === start.line - 1 && column < start.column) continue;
          if (i === end.line - 1 && column + inner.length > end.column) continue;
          if (child.type !== 'text' && markdown.slice(start.offset, end.offset) !== inner) continue;
          standalone.set(i, inner);
        }
      }
    }
    if ('children' in node) node.children.forEach(visit);
  };
  visit(tree);
  // 顶层节点的末行从 1 开始计数，正好是按 0 计数的下一行插入点。
  const blockEnds = new Array<number | undefined>(lines.length);
  for (const { position } of tree.children) {
    if (position) blockEnds.fill(position.end.line, position.start.line - 1, position.end.line);
  }
  // 定义可能出现在图片之后。原稿和新稿使用相同的地址解析与计数。
  for (const node of assets) {
    const definition = 'identifier' in node ? definitions.get(node.identifier) : undefined;
    const url = 'url' in node ? node.url : definition?.url;
    if (!url?.startsWith('/api/assets/')) continue;
    if (node.type === 'link' || node.type === 'linkReference') {
      // 原有链接可能换行、移出表格或由引用式转成行内。按目标及显示文字认同一条链接。
      const raw = markdown.slice(node.position?.start.offset, node.position?.end.offset);
      links.set(raw, JSON.stringify([url, linkLabel(node).replace(/\s+/g, ' ').trim()]));
      continue;
    }
    counts.set(url, (counts.get(url) ?? 0) + 1);
    if (!node.position || node.position.start.line !== node.position.end.line) continue;
    const { start, end } = node.position;
    const i = start.line - 1;
    const raw = markdown.slice(start.offset, end.offset);
    const image = node.type === 'imageReference' && definition ? inlineReference(raw, node, definition) : raw;
    const imageLine = lines[i].replace(raw, () => image);
    const entry = { url, alt: node.alt ?? '', imageLine, image, standalone: standalone.get(i) === raw, quiz: quizAt.get(i) };
    const entries = imageLines.get(i);
    if (entries) entries.push(entry);
    else imageLines.set(i, [entry]);
  }
  return { lines, hidden, blockEnds, imageLines, standalone, counts, links, quizPositions, quizAt };
}
