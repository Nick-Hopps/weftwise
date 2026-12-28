import type { Root, RootContent } from 'mdast';
import { createArticleParser } from '@/lib/article-toc';
import { normalizeMathDelimiters, normalizeMathWithOffsets } from '@/lib/math-delimiters';
import type { WebSearchResult } from '../../search/web-search';
import { digit } from '../../sources/numeric-boundary';
import { parseFrontmatter } from '../../wiki/frontmatter';
import { extractWikiLinks } from '../../wiki/wikilinks';
import { findStatement, formulaText, lineStart, preceding, uniqueExcerptStart, VerificationExcerpts, withoutMathComments } from './verification-excerpts';

export interface ClaimEvidence {
  query: string;
  reason: string;
  excerpt: string;
  results: WebSearchResult[];
}

interface VerificationDraft {
  content?: string;
  relevantChunks?: Array<{ text?: string }>;
}

type VerificationStage = 'self' | 'triage' | ClaimEvidence[];

interface Edit {
  before: string;
  after: string;
  kind?: unknown;
  quote?: unknown;
  citations?: unknown;
}

export interface EditRange { start: number; end: number }
interface ContainerRange extends EditRange { marker: string; divider?: number }
interface Replacement extends EditRange { text: string; sourced: boolean; snippets: string[] }
interface Expression { raw: string; obscuresText: boolean }

const parser = createArticleParser(true);
const numericLiteral = new RegExp(digit.source + '+(?:[.,]' + digit.source + '+)*', 'gu');
const inWord = new RegExp("(?<=\\p{Script=Latin}|" + digit.source + ")['’](?=\\p{Script=Latin})", 'gu');
const sentences = new Intl.Segmenter('zh', { granularity: 'sentence' });

function mathExpression(body: string, node: Extract<RootContent, { type: 'math' | 'inlineMath' }>): Expression {
  const raw = body.slice(node.position?.start.offset, node.position?.end.offset);
  // TeX 从未转义的百分号起忽略整行。先跳过成对的反斜杠，不能把 \\% 误当成 \%。
  const comment = withoutMathComments(node.value) !== node.value;
  const fence = node.type === 'math' && raw.match(/^\${2,}/)?.[0];
  const closing = fence && raw.match(/(?:\r\n?|\n)[ \t>]*(\${2,})[ \t]*$/)?.[1];
  const unclosed = fence && (!closing || closing.length < fence.length);
  return { raw, obscuresText: Boolean(comment || unclosed || (node.type === 'math' && node.meta)) };
}

function checkMath(before: Expression[], after: Expression[]) {
  const remaining = Map.groupBy(before, expression => expression.raw);
  const added = after.filter(expression => !remaining.get(expression.raw)?.pop());
  if (added.some(expression => expression.obscuresText)) {
    throw new Error('Verification cannot hide text in a math comment or unclosed formula');
  }
  const removed = [...remaining.values()].flat();
  return (original: string) => {
    if (!added.length) return false;
    const text = normalizeMathDelimiters(original);
    return added.some(expression => expression.raw.includes(text)) && !removed.some(expression => expression.raw.includes(text));
  };
}

/** 纯数字等式也可能是完整原文。单个数字或百分比在无关材料中出现不算依据。 */
function isStatement(value: string): boolean {
  return /\p{L}/u.test(value) || (value.match(numericLiteral)?.length ?? 0) > 1;
}

/** 图注和标签可改。用整篇正文识别跨越替换边界的地址与代码。 */
function parseStructure(body: string) {
  const callouts: ContainerRange[] = [];
  const containers: ContainerRange[] = [];
  const blockQuotes: EditRange[] = [];
  const literalBlocks: EditRange[] = [];
  const protectedParts: string[] = [];
  const mermaid: string[] = [];
  const math: Expression[] = [];
  const visit = (node: Root | RootContent) => {
    // GFM 只显示表头规定的列数。图注和脚注也有独立的显示位置，不能拿来存放正文原话。
    if (node.type === 'tableRow') protectedParts.push('tableRow', String(node.children.length));
    if (node.type === 'tableCell' || node.type === 'image' || node.type === 'imageReference'
      || node.type === 'footnoteDefinition') {
      const start = node.position?.start.offset, end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) containers.push({ start, end, marker: node.type });
      if (start !== undefined && (node.type === 'image' || node.type === 'imageReference')) {
        // 整题都在选区内时，光核对网址和图片顺序仍可能把答案图移到题干。
        const sides = callouts.filter(block => block.end > start && block.marker.toLowerCase() === '[!quiz]')
          .map(block => block.divider !== undefined && start >= block.divider ? 'answer' : 'question');
        protectedParts.push('quiz-image', sides.join('/'));
      }
    }
    switch (node.type) {
      case 'tableRow': case 'math': case 'inlineMath': {
        if (node.type !== 'tableRow') {
          math.push(mathExpression(body, node));
          // 全文提取会保留公式内的 wikilink 源码，阅读页只把公式外的链接渲染为锚点。
          if (node.value.includes('[[')) {
            for (const link of extractWikiLinks(node.value)) protectedParts.push('math-wikilink', link.raw);
          }
        }
        if (node.type === 'inlineMath' && !isStatement(formulaText(node.value))) break;
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start !== undefined && end !== undefined) literalBlocks.push({ start, end });
        break;
      }
      case 'blockquote': {
        const first = node.children[0];
        const head = first?.type === 'paragraph' ? first.children[0] : undefined;
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start === undefined || end === undefined) break;
        const marker = head?.type === 'text' && head.value.match(/^\[![\w-]+\]/)?.[0];
        if (marker) {
          // 阅读页按第一个分隔符折叠答案。失去题型或分隔符会让答案出现在题干里。
          const divider = node.children.find(child => child.type === 'thematicBreak')?.position?.end.offset;
          const callout = { start, end, marker, divider };
          callouts.push(callout);
          containers.push(callout);
        } else blockQuotes.push({ start, end });
        break;
      }
      // 阅读页不会展示 HTML 注释、元数据或未被引用的脚注。不能把原文搬进去冒充保留。
      case 'html': case 'yaml':
        protectedParts.push(node.type, node.value);
        break;
      case 'link': case 'image':
        protectedParts.push(node.type, node.url, node.title ?? '');
        break;
      case 'definition':
        protectedParts.push(node.type, node.identifier, node.url, node.title ?? '');
        break;
      case 'linkReference': case 'imageReference': case 'footnoteReference': case 'footnoteDefinition':
        protectedParts.push(node.type, node.identifier);
        break;
      case 'code': case 'inlineCode': {
        const raw = body.slice(node.position?.start.offset, node.position?.end.offset);
        if (node.type === 'code' && node.lang === 'mermaid') {
          protectedParts.push('mermaid');
          mermaid.push(raw);
        } else protectedParts.push(node.type, raw);
        break;
      }
    }
    if ('children' in node) node.children.forEach(visit);
  };
  const tree = parser.parse(body);
  visit(tree);
  for (const link of extractWikiLinks(body)) protectedParts.push('wikilink', link.raw);
  return { callouts, containers, blockQuotes, literalBlocks, protectedParts, mermaid, tree, math };
}

/** 摘录、修订和引语始终按原稿坐标定位。只有写入时会重排公式，才需要另看一遍最终结构。 */
function verificationStructure(body: string) {
  const raw = parseStructure(body);
  const normalized = /\$\$|\\[([]/.test(body) ? normalizeMathDelimiters(body) : body;
  const written = normalized === body ? raw : parseStructure(normalized);
  return { ...raw, written, normalized };
}

function removedContainer(block: ContainerRange, edits: Replacement[]) {
  return edits.some(edit => !edit.text.trim() && edit.start <= block.start && edit.end >= block.end);
}

/** 按修订长度平移原有边界。空白变化可以忽略，容器和答案分隔符不能越过未选中的文字。 */
function checkContainers(before: ContainerRange[], after: ContainerRange[], edits: Replacement[], body: string, result: string) {
  const kept = before.filter(block => !removedContainer(block, edits));
  const aligned = (old: number | undefined, next: number | undefined, boundary?: 'end' | 'answer' | 'quiz-start' | 'quiz-end') => {
    if (old === undefined || next === undefined) return old === next;
    let position = old;
    for (const { start, end, text } of edits) {
      if (start >= old) break;
      // 选区恰好以图片等容器结尾，全文照留并在其后追加说明时，该容器的末尾没有移动。
      if (boundary === 'end' && end === old && position === next && text.startsWith(body.slice(start, end))) return true;
      if (end > old) {
        // 边界本身在选区内时，仍须处于替换后的同一范围内。
        const left = position - (old - start);
        // 同一修订跨过首条分隔符时，至少有一侧要原样保留，才能确定没有换成解析区内的另一条。
        // 题干和答案都要改时可分别定位，前面修订引起的位移已经计入 left。
        if (boundary === 'answer') {
          const cut = next - left;
          if (cut < 0 || cut > text.length) return false;
          const previous = body.slice(old, end), current = text.slice(cut);
          if (body.slice(start, old) === text.slice(0, cut) || previous === current) return true;
          // 允许在折叠区开头另起一行补充说明。略过分隔符后的空引用行，答案从原行起须完整保留。
          const answer = previous.replace(/^(?:(?:\r\n?|\n)[ \t>]*(?=[\r\n]))+/, '');
          return /[^>\s]/.test(answer) && current.endsWith(answer);
        }
        position = Math.max(left, Math.min(next, left + text.length));
        // 选区可携带题外换行或上下文。核对两端的题外部分，不能因为多选了换行就把答案移出题框。
        if (boundary === 'quiz-start' || boundary === 'quiz-end') {
          const cut = position - left, atStart = boundary === 'quiz-start';
          const outside = (atStart ? body.slice(start, old) : body.slice(old, end)).trim();
          const changed = (atStart ? text.slice(0, cut) : text.slice(cut)).trim();
          // 题框也可能只是题外原句的定位上下文。只有原来选中了题外文字且题内部分未改时才允许改它。
          if (outside !== changed) {
            const intact = atStart ? body.slice(old, end) === text.slice(cut) : body.slice(start, old) === text.slice(0, cut);
            // 允许就地更正题外的段落，不允许在题框旁额外插入答案段落。
            if (!outside || !intact || parser.parse(changed).children.length > parser.parse(outside).children.length) return false;
          }
        }
        break;
      }
      position += text.length - (end - start);
    }
    return !result.slice(Math.min(position, next), Math.max(position, next)).trim();
  };
  if (kept.length !== after.length || kept.some((block, i) => {
    const next = after[i], quiz = block.marker.toLowerCase() === '[!quiz]';
    return block.marker !== next.marker
      || !aligned(block.start, next.start, quiz ? 'quiz-start' : undefined)
      || !aligned(block.end, next.end, quiz ? 'quiz-end' : 'end')
      || !aligned(block.divider, next.divider, quiz ? 'answer' : undefined);
  })) {
    throw new Error('Verification cannot move text across Markdown container or answer boundaries');
  }
  // 一个选区内也可能同时出现原话、图片和答案。按原话范围在各容器里的相对位置核对，不能只找相同源码。
  const location = (ranges: ContainerRange[], start: number, length: number) => {
    const relative = (offset: number) => Math.min(length, Math.max(0, offset - start));
    return ranges.flatMap((range, i) => range.start >= start + length || range.end <= start ? []
      : [i, relative(range.start), relative(range.divider ?? range.end), relative(range.end)]);
  };
  return (start: number, retained: number, length: number) => {
    const old = location(kept, start, length);
    const current = location(after, retained, length);
    return old.length === current.length && old.every((value, i) => value === current[i]);
  };
}

/** 仅联网核查模板允许给含特殊字符的方框标签加引号、删行尾空白。其他字符逐一保持。 */
function allowedMermaidEdit(before: string, after: string): boolean {
  const labels = /(\[[^[\]\r\n]*\])/g;
  // 保留分隔符，标签修正不可改动原有换行。
  const lines = after.split(/(\r\n?|\n)/);
  const original = before.split(/(\r\n?|\n)/);
  return original.length === lines.length && original.every((line, i) => {
    if (line === lines[i]) return true;
    if (i === 0 || i % 2 === 1) return false;
    const parts = line.split(labels);
    const revised = lines[i].split(labels);
    return parts.length === revised.length && parts.every((part, j) => {
      if (part === revised[j]) return true;
      if (j === parts.length - 1) return part.replace(/[ \t]+$/, '') === revised[j];
      return j % 2 === 1 && /[()（）:：,，]/.test(part) && !part.includes('"')
        && revised[j] === '["' + part.slice(1, -1) + '"]';
    });
  });
}

const closingQuote = new Map([['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['«', '»'], ['"', '"'], ["'", "'"]]);

/** 同一段内按引号类型配对。保留原始偏移，不让嵌套的引号、英文撇号或尺寸符号截短引文。 */
function* quotedRanges(block: string) {
  const masked = block.replace(inWord, 'ʼ');
  const marks = masked.matchAll(/[“”‘’「」『』«»"']/gu);
  for (const [close, group] of Map.groupBy(marks, ([ch]) => closingQuote.get(ch) ?? ch)) {
    const opened: number[] = [];
    const straight = close === '"' || close === "'";
    const startsWord = (at: number) => (!at || /[\s\p{Ps}\p{Pi}:：]/u.test(block[at - 1])) && /\S/u.test(block[at + 1] ?? '');
    // 从右向左先配掉后续的独立引语或内层引语，剩余的闭引号才可用于当前尚未闭合的引文。
    const remaining = new Array<number>(group.length + 1);
    remaining[group.length] = 0;
    for (let i = group.length - 1; i >= 0; i--) {
      const { 0: mark, index } = group[i];
      const opening = mark !== close || (straight && startsWord(index));
      remaining[i] = Math.max(0, remaining[i + 1] + (opening ? -1 : 1));
    }
    for (const [i, { 0: mark, index }] of group.entries()) {
      const prev = preceding(block, index);
      const unit = straight && digit.test(prev);
      const single = mark === "'" || mark === '’';
      if (opened.length && single && /^\d{2}s\b/i.test(block.slice(index + 1, index + 5))) continue;
      if (mark !== close || (straight && (!opened.length || startsWord(index)))) {
        if (!unit && !(single && /\p{Script=Latin}/u.test(prev))) opened.push(index);
        continue;
      }
      if (!opened.length) continue;
      if ((unit || (single && /[sS]/.test(prev))) && remaining[i + 1] >= opened.length) continue;
      const start = opened.pop()!;
      if (index > start + 1) yield { start, end: index + 1 };
    }
  }
}

/** 从输入正文划出整句和引语，不能靠截短 before 绕过原话保护，也不把孤立的同值数字当作引语。 */
function checkVerbatim(
  body: string, result: string, before: ReturnType<typeof verificationStructure>, after: ReturnType<typeof verificationStructure>,
  edits: Replacement[], sources: string[], excerpts: VerificationExcerpts,
) {
  const { tree, blockQuotes, literalBlocks } = before;
  const sameLocation = checkContainers(before.containers, after.containers, edits, body, result);
  const movedIntoMath = checkMath(before.written.math, after.written.math);
  const local = excerpts.statements(sources);
  const statements = new Set([...local, ...edits.flatMap(edit => edit.snippets)]);
  const offsets = excerpts.prose(body, tree);
  const protectRange = (start: number, end: number, statement?: string, quoted: 'claim' | 'label' | false = false,
    left = start, right = end) => {
    // 先把原话区间平移到整批修订后的正文。跨越边界的修订可连同语境一起定位，
    // 仅相邻的修订只能改变边界，不能用它另附的相同句子冒充被改掉的原话。
    let from = start, to = end, protectedText = false;
    const row = offsets.rows.get(start);
    const matches = (source: string) => statement !== undefined && (findStatement(source, statement) >= 0
      || (row !== undefined && source.includes('|') && excerpts.prose(source).rowKeys.has(row)));
    for (const edit of edits) {
      if (edit.start > right) break;
      const delta = edit.text.length - (edit.end - edit.start);
      if (edit.end <= start) from += delta;
      else if (edit.start < start) from -= start - edit.start;
      if (edit.start < end) to += delta + Math.max(0, edit.end - end);
      // 网页摘录只对实际引用该摘录且涉及原话的修订有效。
      if (edit.end >= left) protectedText ||= statement === undefined || quoted === 'claim' || (quoted === 'label' && !edit.sourced)
        || local.some(matches) || edit.snippets.some(matches);
    }
    if (!protectedText) return;
    const original = body.slice(start, end);
    const retained = excerpts.find(result, original, from);
    if (retained < 0 || retained + original.length > to || !sameLocation(start, retained, original.length)
      || movedIntoMath(original)) {
      throw new Error('Cannot replace a verbatim source statement');
    }
  };
  // 同时检查原稿与解码后的引号，复算说明要加在完整引语之后。
  for (const { start, end } of blockQuotes) protectRange(start, end);
  const protectQuotes = (block: string, base: number, visible: boolean) => {
    const text = visible ? offsets.text : body;
    for (const range of quotedRanges(block)) {
      const start = base + range.start, end = base + range.end;
      const statement = text.slice(start + 1, end - 1);
      // 引号和引导冒号按同一种文字判断。排版标记不能把直接引语变成可订正的称谓。
      let prefix = start - 1;
      while (prefix >= 0 && /[\s*_~]/u.test(text[prefix])) prefix--;
      const claim = digit.test(statement) || /[。！？.!?；;，,]/u.test(statement) || /[:：]/.test(text[prefix] ?? '');
      protectRange(visible ? offsets.starts[start] : start, visible ? offsets.ends[end - 1] : end,
        statement, claim ? 'claim' : 'label');
    }
  };
  for (const { start, end, from, to } of offsets.blocks) {
    const raw = body.slice(start, end), visible = offsets.text.slice(from, to);
    protectQuotes(visible, from, true);
    if (raw !== visible) protectQuotes(raw, start, false);
  }
  const { text, starts, ends } = offsets.comparable;
  const protect = (index: number, visible: string) => {
    // 数字旁的空白、强调或链接标记并不能阻止相邻修订给它添上负号或百分号。
    let left = index, right = index + visible.length;
    while (left > 0 && /[\p{Zs}\t]/u.test(text[left - 1])) left--;
    while (right < text.length && /[\p{Zs}\t]/u.test(text[right])) right++;
    protectRange(starts[index], ends[index + visible.length - 1], visible, false,
      ends[left - 1] ?? 0, starts[right] ?? body.length);
  };
  if (!statements.size) return;
  // 原样照录的整行数据可能没有文字和句末标点，不能拆成孤立的数字来判断。
  for (const { start, end } of literalBlocks) protectRange(start, end, body.slice(start, end).trim());
  for (const { segment, index } of sentences.segment(text)) {
    const sentence = segment.trim().replace(/^(?:>[ \t]*)+/, '');
    if (isStatement(sentence)) protect(index + segment.indexOf(sentence), sentence);
  }
  // 正文可能加了“据报告”等引导语，材料分行或分块时也可能没有句号。
  // 反向匹配完整来源句，要求正文在该句后有边界，避免命中更长的数字或单词。
  // 同一原句可能出现在多个分块和排版投影中。只定位一次，具体归属仍由 protectRange 按修订核对。
  const located = new Set<string>();
  for (const source of statements) {
    for (const { segment } of sentences.segment(source)) {
      const sentence = segment.trim().replace(/[。！？.!?；;，,：:、…]+$/u, '').trimEnd();
      if (located.has(sentence) || !isStatement(sentence)) continue;
      located.add(sentence);
      for (let i = findStatement(text, sentence); i >= 0; i = findStatement(text, sentence, i + sentence.length)) {
        const tail = text[i + sentence.length];
        if (!tail || /[\s\p{P}]/u.test(tail)) protect(i, sentence);
      }
    }
  }
}

/** 模型判断含义。程序只接受本次提供的原文片段，不能把另一个问题搜到的网页拿来作证。 */
function webCitations(edit: Edit, evidence: ClaimEvidence[], excerpts: VerificationExcerpts): WebSearchResult[] {
  const hits = evidence.filter(item => item.excerpt === edit.before).flatMap(item => item.results);
  if (!Array.isArray(edit.citations) || !edit.citations.length) throw new Error('Missing claim evidence');
  return edit.citations.map(citation => {
    const quote = citation?.quote;
    if (typeof quote !== 'string' || !quote.trim()) throw new Error('Missing citation excerpt');
    const hit = hits.find(result => result.url === citation.url && excerpts.has(result.snippet, quote));
    if (!hit) throw new Error('Citation does not match the selected claim and snippet');
    return hit;
  });
}

function checkLocal(
  edit: Edit, body: string, sources: Array<{ text: string }>, stage: 'triage' | 'self', start: number, callouts: EditRange[],
  excerpts: VerificationExcerpts,
): string {
  const { kind, quote, before, after } = edit;
  // 兼容旧版自检模板。旧筛选模板没有正文修改权限。
  if (stage === 'self' && kind === undefined && quote === undefined) return after;
  if (typeof quote !== 'string' || !quote.trim()) throw new Error('Missing local evidence');
  const includesQuote = (text: string) => excerpts.has(text, quote);
  const inSource = sources.some(chunk => excerpts.hasSource(chunk, quote));
  switch (kind) {
    case 'source':
      if (inSource && (!includesQuote(before) || includesQuote(after))) return after;
      break;
    case 'conflict':
      // 来源原话连同错误一起保留，复算或分歧说明只能追加。
      if ((inSource || includesQuote(body)) && excerpts.find(after, before) === 0 && after.slice(before.length).trim()) return after;
      break;
    case 'calculation':
      if (includesQuote(body)) return after;
      break;
    case 'aid': {
      // 不能从一个引用行跨到普通段落。CommonMark 允许不带 > 的惰性续行，也保守跳过。
      const explicitQuote = (text: string) => text.split(/\r\n?|\n/).every(line => /^ {0,3}>/.test(line));
      const prefix = body.slice(lineStart(body, start), start);
      const end = start + before.length;
      const block = callouts.find(range => start >= range.start && end <= range.end);
      if (stage === 'self' && includesQuote(body) && block && !prefix.trim()
          && explicitQuote(before) && (!after.trim() || explicitQuote(after))) {
        // 删除一行或行首句子时，不能把同一题中的其余文字变成独立段落或另一条引用。
        if (!after.trim() && body.slice(end, block.end).trim()) return /[\r\n]/.test(body[end]) ? '>' : '> ';
        return after;
      }
      break;
    }
  }
  throw new Error('Local verification lacks matching evidence or alters a source statement');
}

/**
 * 每次响应都基于同一份输入正文定位，整组校验完成才应用。失败时调用方沿用该阶段底稿。
 * 只收网页核查实际用过的检索结果，标题与网址均不采用模型自填值。
 */
export function applyVerificationEdits(
  page: VerificationDraft,
  edits: unknown,
  stage: VerificationStage,
) {
  return verifyBatch(page, edits, stage);
}

function verifyBatch(
  page: VerificationDraft, edits: unknown, stage: VerificationStage,
  recovery?: { body: string; original: ReturnType<typeof verificationStructure>; excerpts: VerificationExcerpts },
): { content: string; cited: WebSearchResult[]; ranges: EditRange[]; accepted: number } {
  if (!Array.isArray(edits)) throw new Error('Invalid verification edits');
  const content = page.content ?? '';
  const cited: WebSearchResult[] = [];
  if (!edits.length) return { content, cited, ranges: [], accepted: 0 };
  const body = recovery?.body ?? parseFrontmatter(content).body;
  const original = recovery?.original ?? verificationStructure(body);
  const excerpts = recovery?.excerpts ?? new VerificationExcerpts();
  excerpts.prose(body, original.tree);
  const { callouts } = original;
  const sources = (page.relevantChunks ?? []).filter((chunk): chunk is { text: string } => typeof chunk?.text === 'string');
  const replacements = edits.map((edit: Edit) => {
    if (typeof edit?.before !== 'string' || typeof edit.after !== 'string') {
      throw new Error('Invalid verification replacement');
    }
    const { before, after } = edit;
    // 旧版自检保留原协议。内置核查只允许删掉错误的学习辅助。
    if (!after.trim() && !(stage === 'self' && (edit.kind === 'aid' || edit.kind === undefined))) {
      throw new Error('Verification cannot erase a claim');
    }
    const start = uniqueExcerptStart(body, before, excerpts);
    if (start < 0) {
      throw new Error('Verification excerpt must match exactly once');
    }
    // 引用由服务端追加到页头。局部改动也不能在图注等非链接节点内塞入新地址。
    for (const [address] of after.matchAll(/(?:https?:\/\/|\/api\/assets\/)[^\s)\]>]+/gi)) {
      if (!before.includes(address)) throw new Error('Verification edit introduced an address');
    }
    const hits = Array.isArray(stage) ? webCitations(edit, stage, excerpts) : [];
    cited.push(...hits);
    const snippets = excerpts.statements(hits.map(hit => hit.snippet));
    const text = Array.isArray(stage) ? after : checkLocal(edit, body, sources, stage, start, callouts, excerpts);
    // 引语和原句会继续留在正文中，重复核查时不要再追加一遍相同解释。
    const alreadyAppended = text.startsWith(before) && body.startsWith(text, start);
    const sourced = Array.isArray(stage) || edit.kind === 'source';
    return { start, end: start + before.length, text: alreadyAppended ? before : text, sourced, snippets };
  }).sort((a, b) => a.start - b.start);
  let result = '';
  let offset = 0;
  for (const { start, end, text } of replacements) {
    if (start < offset) throw new Error('Overlapping verification edits');
    result += body.slice(offset, start) + text;
    offset = end;
  }
  result += body.slice(offset);
  const revised = verificationStructure(result);
  // 局部恢复只处理块内订正。不得借改换行或容器将相邻未采用的文字带入修订。
  if (recovery) {
    if (!sameBlocks(original.tree, revised.tree, replacements)
      || (original.written.tree !== original.tree || revised.written.tree !== revised.tree)
        && !sameBlocks(original.written.tree, revised.written.tree)) {
      throw new Error('Partial verification cannot restructure the article');
    }
  }
  excerpts.prose(result, revised.tree);
  checkVerbatim(body, result, original, revised, replacements, sources.map(chunk => chunk.text), excerpts);
  checkProtectedParts(original, revised, Array.isArray(stage));
  if (original.tree !== original.written.tree || revised.tree !== revised.written.tree) {
    checkProtectedParts(original.written, revised.written, Array.isArray(stage));
    // 只用原稿位置判断整块删除。归一后用节点顺序比对，不能把原稿偏移套在写入稿上。
    const kept = original.written.callouts.filter((_, i) =>
      original.written.callouts.length !== callouts.length || !removedContainer(callouts[i], replacements));
    const next = revised.written.callouts;
    if (kept.length !== next.length || kept.some((block, i) => block.marker !== next[i].marker
      || (block.divider === undefined) !== (next[i].divider === undefined))) {
      throw new Error('Verification cannot hide a Markdown container or its answer boundary');
    }
    // 只归一题首到首条分隔符的前缀。若公式跨过该行，全文解析可能改用解析区里的另一条分隔符。
    const quizzes = revised.callouts.filter(block => block.marker.toLowerCase() === '[!quiz]');
    const writtenQuizzes = revised.written.callouts.filter(block => block.marker.toLowerCase() === '[!quiz]');
    if (quizzes.length !== writtenQuizzes.length || quizzes.some((quiz, i) => {
      const next = writtenQuizzes[i];
      if (quiz.divider === undefined || next.divider === undefined) return quiz.divider !== next.divider;
      return normalizeMathDelimiters(result.slice(quiz.start, quiz.divider))
        !== revised.normalized.slice(next.start, next.divider);
    })) throw new Error('Verification cannot change the first written answer boundary');
  }
  // 局部恢复不能凭原样返回的本地建议宣称已有订正或排除后续外查。
  // 网页核查保留原句时仍会补充证据。整批通过时沿用原来的防重复外查规则。
  const effective = Array.isArray(stage) ? replacements
    : replacements.filter(({ start, end, text }) => body.slice(start, end) !== text);
  const ranges = (recovery ? effective : replacements).map(({ start, end }) => ({ start, end }));
  return { content: content.slice(0, content.length - body.length) + result, cited, ranges, accepted: effective.length };
}

function checkProtectedParts(
  { protectedParts, mermaid }: ReturnType<typeof parseStructure>, revised: ReturnType<typeof parseStructure>, web: boolean,
) {
  if (protectedParts.length !== revised.protectedParts.length
    || protectedParts.some((part, i) => part !== revised.protectedParts[i])
    || mermaid.length !== revised.mermaid.length
    || mermaid.some((part, i) => part !== revised.mermaid[i]
      && !(web && allowedMermaidEdit(part, revised.mermaid[i])))) {
    throw new Error('Verification cannot alter links, code, HTML or metadata');
  }
}

/** 按编辑长度平移顶层块边界。容器内部只允许改内容，不能搬动列表项、题目分隔线或表格行。 */
function sameBlocks(before: Root | RootContent, after: Root | RootContent, edits?: Replacement[]): boolean {
  if (before.type !== after.type) return false;
  if (before.type === 'heading' && after.type === 'heading') return before.depth === after.depth;
  if (before.type === 'list' && after.type === 'list'
    && (before.ordered !== after.ordered || before.start !== after.start)) return false;
  if (before.type !== 'root' && before.type !== 'blockquote' && before.type !== 'list' && before.type !== 'listItem'
    && before.type !== 'footnoteDefinition' && before.type !== 'table' && before.type !== 'tableRow') return true;
  if (!('children' in after) || before.children.length !== after.children.length) return false;
  let delta = 0, cursor = 0;
  return before.children.every((node, index) => {
    const other = after.children[index];
    if (edits) {
      if (node.position!.start.offset! + delta !== other.position!.start.offset) return false;
      const end = node.position!.end.offset!;
      while (cursor < edits.length && edits[cursor].start < end) {
        const edit = edits[cursor++];
        delta += edit.text.length - (edit.end - edit.start);
      }
      if (end + delta !== other.position!.end.offset) return false;
    }
    return sameBlocks(node, other);
  });
}

/** 最坏情况下每组都要重验全文。仅对失败后的同步恢复设限，不限制整批通过的正常修订。 */
const MAX_RECOVERY_EDITS = 32;

function independentGroups(
  body: string, original: ReturnType<typeof verificationStructure>, edits: Edit[], stage: VerificationStage,
) {
  // 同一段落、列表、引用（含整道题）、围栏或表格不能拆开。原稿和写入稿都要能定位。
  const positions = original.tree === original.written.tree ? undefined : normalizeMathWithOffsets(body);
  const blocks = (tree: Root, offsets?: typeof positions) => tree.children.map(node => {
    const start = node.position!.start.offset!, end = node.position!.end.offset!;
    return { start: offsets ? offsets.start(start) : start, end: offsets ? offsets.end(end) : end };
  });
  const raw = blocks(original.tree);
  const written = positions ? blocks(original.written.tree, positions) : raw;
  const excerpts = new VerificationExcerpts();
  excerpts.prose(body, original.tree);

  const located = [];
  for (const edit of edits) {
    if (typeof edit?.before !== 'string' || typeof edit.after !== 'string') return [];
    if (Array.isArray(stage)) {
      if (!Array.isArray(edit.citations)) return [];
    } else if (typeof edit.quote !== 'string' || typeof edit.kind !== 'string'
      || !['source', 'calculation', 'conflict', 'aid'].includes(edit.kind)) return [];
    const start = uniqueExcerptStart(body, edit.before, excerpts);
    if (start < 0) return [];
    const contains = (block: EditRange) => block.start <= start && start + edit.before.length <= block.end;
    const block = raw.find(contains), finalBlock = written.find(contains);
    if (!block || !finalBlock) return [];
    const queries = Array.isArray(stage)
      ? stage.filter(item => item.excerpt === edit.before).map(item => item.query.trim()) : [];
    // 只把读取了被改块的建议与它相连。多条修订均引用同一张未动的表时，仍各自校验。
    const quote = !Array.isArray(stage) && edit.kind !== 'source' && typeof edit.quote === 'string' ? edit.quote : '';
    const reads = (range: EditRange) => {
      if (!quote) return false;
      const found = body.indexOf(quote, Math.max(0, range.start - quote.length + 1));
      return found !== -1 && found < range.end;
    };
    located.push({ edit, block, finalBlock, queries, reads });
  }

  // 后出现的计算前提可能同时关联两组，合并所有直接或间接依赖，不依赖候选顺序。
  let groups: (typeof located)[] = [];
  for (const item of located) {
    const connected = groups.filter(group => group.some(other =>
      item.block === other.block || item.finalBlock === other.finalBlock
      || item.queries.some(query => other.queries.includes(query))
      || item.reads(other.block) || other.reads(item.block)
      || item.reads(other.finalBlock) || other.reads(item.finalBlock)));
    groups = groups.filter(group => !connected.includes(group));
    groups.push([...connected.flat(), item]);
  }
  return groups.map(group => group.map(item => item.edit));
}

/** 优先整批严格校验。失败时只恢复有独立位置和证据的结构化建议，最后按原顺序重验合稿。 */
export function applyIndependentVerificationEdits(page: VerificationDraft, edits: unknown, stage: VerificationStage) {
  try {
    const result = applyVerificationEdits(page, edits, stage);
    return { ...result, rejected: result.ranges.length - result.accepted };
  } catch (error) {
    if (!Array.isArray(edits) || edits.length < 2 || edits.length > MAX_RECOVERY_EDITS) throw error;
    const { body } = parseFrontmatter(page.content ?? '');
    const original = verificationStructure(body);
    const groups = independentGroups(body, original, edits, stage);
    if (groups.length < 2) throw error;
    // 各组复核同一份原料，正文和长来源的可见位置在本次恢复内复用。
    const recovery = { body, original, excerpts: new VerificationExcerpts() };
    const accepted = new Set<Edit>();
    for (const group of groups) {
      try {
        verifyBatch(page, group, stage, recovery);
        for (const edit of group) accepted.add(edit);
      } catch {
        // 此组及其所有依赖保留原稿，不登记范围和网页。
      }
    }
    if (!accepted.size || accepted.size === edits.length) throw error;
    const kept = edits.filter(edit => accepted.has(edit));
    const result = verifyBatch(page, kept, stage, recovery);
    if (!result.accepted) throw error;
    return { ...result, rejected: edits.length - result.accepted };
  }
}
