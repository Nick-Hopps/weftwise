import { createDocument } from '@mixmark-io/domino';
import katex from 'katex';
import type { Root, RootContent } from 'mdast';
import { createArticleParser } from '@/lib/article-toc';
import { normalizeMathDelimiters, normalizeMathWithOffsets, texForRendering } from '@/lib/math-delimiters';
import type { WebSearchResult } from '../../search/web-search';
import { digit, endsInComparison, startsDigit } from '../../sources/numeric-boundary';
import { parseFrontmatter } from '../../wiki/frontmatter';
import { extractWikiLinks } from '../../wiki/wikilinks';
import { claimWords, findStatement, formulaText, lineStart, preceding, uniqueExcerptStart, VerificationExcerpts, withoutMathComments } from './verification-excerpts';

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
const words = new Intl.Segmenter('zh', { granularity: 'word' });
// 数值本身或前置单位不构成断言。比较式可仅给出一个界限，中文比较词可能被分成两个词。
// 可表示数值比较、相等和近似的符号。误差、区间和箭头本身不构成判断。
const comparisonSign = /[=＝<>＜＞∝∼≁-≹⋘-⋝⋦⋧⩽⩾⪅-⪌⪕⪖]/u;
const mathOperators = new RegExp(comparisonSign.source + '+|\\\\[A-Za-z]+', 'gu');
const comparisons = /(?:[不未](?:应[当该]?|得|可|再)?)?(?:[大小高低多少等超优劣]于|超过|达到)|不到|不及|不足|至少|至多|[以之][内外上下]|\b(?:not )?(?:(?:less|more|greater) than|than|at (?:most|least)|up to|below|above|under|over|exceeds?|equals?)\b/giu;
const leadingComparison = new RegExp('^(?:' + comparisons.source + ')(?=\\s*[+−-]?\\p{N})', 'iu');
// “分为”“才有”可能被切成一个词。数量后的判断、资格条件和数值变化按原短语查，数值本身仍不作断言。
const predicate = /相差|达标|[及合]格|[即就才便][可能]|[是为](?:[上下]限|界限?|限额|标准|阈值|底线|[+−-]?\p{N})|[\p{N}%％‰‱]\p{Ideographic}{0,4}[为是才即就便须](?=\p{Ideographic}|\p{N})/u;
// 量词本身不能构成判断。“共有”和“比乙多”等谓语直接领起读数；结果须有明确的主体。
const reportedCount = /(?:共(?:有|计)?|总计|合计|累计|包含|包括|现有|计有|录得|记录了|招募了|收集了|约有|仅有|其中有|实际有|比[^，,。！？!?；;()（）\n]{1,24}[多少高低快慢大小长短轻重早晚](?:出|了)?)[+−-]?\p{N}/u;
// 明确的计量动作直接领起读数。数值与单位、工时和人员称谓单独出现时仍不据此关联。
// 分词器可能把“含有”“只有”“仅需”整体切出。直接检查领起数量的谓词，排除“所有”这类定语。
const measurementVerb = /(?:(?<!所)有|[含需耗占]|花了|[耗用历需]时|[耗花]费|持续|[占使共只仅]用|用去|需要|测[得出]|运行|执行|训练|容纳|纳入|选取|[高多长]达|占到|包含|包括)(?:[了为仅约近]|大约)*[+−-]?\p{N}/u;
// 英文保留词界，读数需紧随谓语。排除定语和从句，last、report 等歧义词的原形还要核对前面的主语。
const englishCountVerb = /(?:has|have|had|took|costs?|(?:take|use|require|include|comprise|feature|involve|share)[sd]?|(?:pack|need|contain|employ|enroll?|assign|count|record|recruit)(?:s|ed)?|(?:last|report)(?:s|ed)|(?<=(?:s|\bwe|\bthey|\byou|\bI) )(?:last|report)|consist(?:s|ed)? of|(?:runs?|ran) for)/iu;
// answers 等也可作标签。现在时后还要有数值之外的宾语或百分号。概率短语前须有动作。
const englishAction = /(?:answers?(?= [^,;!?\n]{1,48}[\p{L}%])|answered|(?:mask|retain|predict|select)(?:s|ed)?|(?:replac|scor|solv|sampl)e[sd]?)/iu;
const englishMargin = /(?:(?:lag|trail|lead)s?|trailed|lagged|led|fell|falls?)(?: behind| [\p{L}.-]+(?: [\p{L}.-]+)?)? by/iu;
const englishChance = new RegExp('\\b' + englishAction.source
  + '\\b[^,;.!?\\n]{0,64} with (?:an? )?(?:probability (?:of )?\\d+|\\d+(?:\\.\\d+)?% probability)\\b', 'iu');
const quantityInEnglish = new RegExp('(?:[\\p{L}\\p{N})](?<!\\b(?:an?|the|who|which|that))|(\\bA)) ('
  + englishCountVerb.source + '|' + englishAction.source + '|' + englishMargin.source
  + ') (?:(?:only|just|a total of|about|around|approximately|roughly|exactly|nearly|almost|some|over) )*[+−-]?\\p{N}', 'giu');

function hasEnglishQuantity(text: string) {
  for (const [, label, verb] of text.matchAll(quantityInEnglish)) {
    // “Group A has 30 items”中的 A 是名称。只接受明确的第三人称或过去式，保留“a pack”等名词短语。
    if (!label || (label === 'A' && /(?:s|ed|had|took|ran|fell)$/iu.test(verb.split(' ', 1)[0]))) return true;
  }
  return englishChance.test(text);
}

const resultStatement = /(?<!\p{N})\p{N}+(?:次|轮|项|个|份|组|场|批|例|台|件|种|套)\p{Ideographic}+(?:成功|失败|完成|结束|取消|通过|获批|达标|落选|入选)了?$/u;
const changeInValue = /(?:提[高升]|上[升涨]|增[长加多至]|下[降低跌]|降[低至]|减[少小至]|[升涨跌]至|变化|改变|达到|超过)[了约至到达近为]?[+−-]?\p{N}|\b(?:increas|decreas|improv|chang|reduc)(?:e[ds]?|ing)\b/iu;
const outcome = /(?:及格|[得拿考获评][到了]?(?:[满高低零负]|\p{N}+)分|获得|取得|进入|赢得|晋级|录取|淘汰|入选|入围|出线|获[奖胜准选]|通过|合格|达标|过关)|\b(?:qualif(?:y|ies|ied)|wins?|won|pass(?:es|ed)?|eligible|admitted)\b/iu;
const conditionWord = /^(?:是|为|中?有|也|即|已|均|都|才|了|被|含|可[以能]?|应[该当]?|能|须|算作?|达到?|参加|参与|通过|is|are|was|were|also|must|reaches?|reached)$/iu;
const measureWord = /^(?:个人|[平立]方|[十百千万亿兆]+|[本个名人分秒年月日天周次吨元度岁件台份位条页组箱瓶家张套对种项块班级辆场篇字笔例点倍枚批轮门节步行款所户座支只部段根][内中前后的为]?)$/u;

let unitNames: Set<string> | undefined;

/** 中文分词可能只取到“摄氏度”的前半段。仅在局部恢复需要区分读数和断言时读取本机 ICU 的单位及币名。 */
function measureNames() {
  if (!unitNames) {
    const names = new Set([
      '课时', '学时', '工作日', '百分点', '个百分点', '公分', '公斤', '平米',
      '工时', '工日', '工月', '人工时', '人工日', '工分', '工作小时', '工作周', '工作月', '台时',
      // ICU 只给出一种本地显示名，保留常用的币名、计量全称与简称。
      '澳元', '澳币', '美金', '港币', '日圆', '澳门元', '韩币', '台币', '加元', '加币', '纽元', '新币', '卢布', '法郎',
      '分贝', '千卡', '卡路里', '开氏度', '光年', '海里', '平方公里', '立方米', '转每分', '转每分钟', '安时', '毫安时',
      '人次', '人天', '人日', '人月', '人年', '人时', '人小时', '人工作日', '瓦时', '千瓦', '千瓦时', '兆瓦时', '瓦小时', '千瓦小时', '兆瓦小时',
    ]);
    // 例如不能将“千赫兹”截成“千赫”，也不能让原有“30”与“30 赫兹”合组。
    const scientific = ['瓦特', '伏特', '赫兹', '安培', '欧姆', '亨利', '法拉', '西门子', '牛顿', '焦耳', '帕斯卡',
      '库仑', '韦伯', '特斯拉', '开尔文', '流明', '勒克斯', '摩尔', '坎德拉', '弧度', '立体弧度', '球面度',
      '贝可勒尔', '戈瑞', '希沃特', '开氏度', '比特', '字节', '电子伏特', '秒'];
    for (const name of scientific) {
      names.add(name);
      for (const prefix of '皮纳微毫厘千兆吉太') names.add(prefix + name);
    }
    const currencies = new Intl.DisplayNames('zh', { type: 'currency', fallback: 'none' });
    // Node 22.22.0 列出了这两个代码但尚无中文显示名，与 22.23.2 对齐。
    const fallback: Record<string, string> = { XCG: '加勒比盾', ZWG: '津巴布韦金元' };
    for (const code of Intl.supportedValuesOf('currency')) {
      const name = currencies.of(code) ?? fallback[code];
      if (name) names.add(name);
    }
    for (const unit of Intl.supportedValuesOf('unit')) {
      const format = new Intl.NumberFormat('zh', { style: 'unit', unit, unitDisplay: 'long' });
      const name = format.formatToParts(1).find(part => part.type === 'unit')?.value;
      if (name) names.add(name);
    }
    unitNames = names;
  }
  return unitNames;
}

const namedMeasure = /^(?:平方|立方)?[纳微毫厘千兆吉]?[米克升斤瓦焦伏安欧帕赫牛]$/u;
function followedByMeasure(text: string, at: number, word: string) {
  if (measureWord.test(word)) return true;
  // 分词可能直接给出“万人”“百名”“十公里”。数量级后的单位也用原有量词及单位表核实。
  const scale = word.match(/^[十百千万亿兆]+/u)?.[0].length ?? 0;
  if (scale && measureWord.test(text[at + scale])) return true;
  // “30 人才会开班”“30 元就能申请”中，量词可能和条件的开头被切成同一个词。
  if (measureWord.test(text[at]) && /^[才方就即便则](?=\p{Ideographic})/u.test(text.slice(at + 1))) return true;
  for (const name of measureNames()) {
    if (text.startsWith(name, at) || (scale && text.startsWith(name, at + scale))) return true;
  }
  return namedMeasure.test(word)
    || /^[纳微毫厘千兆吉][米克升瓦焦伏安欧帕赫牛]/u.test(text.slice(at));
}

/** 波浪号在两个数字之间也表示范围。变量与数值的比较仍按普通比较符核对。 */
function rangeTilde(op: string, left: string, right: string) {
  return op === '∼' && /\p{N}\s*$/u.test(left) && /^\s*[+−-]?\p{N}/u.test(right);
}

function comparisonOperator(value: string) {
  // TeX 的正负误差和字面 ±、∓ 一样，限定读数但不构成独立断言。
  return !value.startsWith('\\') || (value !== '\\pm' && value !== '\\mp' && endsInComparison(value, true));
}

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

// 局部依赖和最终写入共用原稿坐标。已存在的追加说明不再写一次。
function replacementText(body: string, start: number, before: string, after: string) {
  return after.startsWith(before) && body.startsWith(after, start) ? before : after;
}

function replaceRanges(
  body: string, replacements: Pick<Replacement, 'start' | 'end' | 'text'>[], from = 0, to = body.length,
) {
  let result = '';
  let offset = from;
  for (const { start, end, text } of replacements) {
    if (start < offset) throw new Error('Overlapping verification edits');
    result += body.slice(offset, start) + text;
    offset = end;
  }
  return result + body.slice(offset, to);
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
    const sourced = Array.isArray(stage) || edit.kind === 'source';
    return { start, end: start + before.length, text: replacementText(body, start, before, text), sourced, snippets };
  }).sort((a, b) => a.start - b.start);
  const result = replaceRanges(body, replacements);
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

interface ClaimEdit {
  edit: Edit;
  offset: number;
  block: EditRange;
  claims: Set<string>;
}

const clauseBreak = /[；;，(（)）]|(?<!\p{N}),|,(?!\p{N})/gu;

/** 保留分句前文和所在范围，不把句子或逗号的序号当作同一对象的证据。 */
function* clauses(text: string) {
  for (const { index, segment } of sentences.segment(text)) {
    let start = 0;
    for (const match of segment.matchAll(clauseBreak)) {
      if (start < match.index) yield { start: index + start, end: index + match.index };
      start = match.index + 1;
    }
    if (start < segment.length) yield { start: index + start, end: index + segment.length };
  }
}

function clauseLead(text: string, at: number) {
  for (const { start, end } of clauses(text)) {
    if (start <= at && at < end) return text.slice(start, at).trimStart();
  }
}

/** 旧说法改在另一对象上出现时，原对象和指标是否仍在其他分句领起读数。
 * 不推断新的比较或换算，也不为无主语的孤立数字建立关联。 */
function otherReadings(text: string, at: number, length: number, lead: string, metric: string) {
  const matches = (part: string) => {
    const subject = part.indexOf(lead);
    if (subject < 0) return false;
    const marker = part.indexOf(metric, subject + lead.length);
    return marker >= 0 && digit.test(part.slice(marker + metric.length));
  };
  let count = 0;
  for (const { start, end } of clauses(text)) {
    // 只排除保留的原话。两条陈述用“而”相连时，中间不一定有标点。
    if (start < at && matches(text.slice(start, Math.min(at, end)))) count++;
    if (end > at + length && matches(text.slice(Math.max(start, at + length), end))) count++;
  }
  return count;
}

/** 同一数值片段前后可能新增否定或范围修饰。跨过排版符，不能因为“不超过”里还含有“超过”就认为没有修改。 */
function beforeClaim(text: string, offset: number) {
  while (offset && /[\p{Zs}\t*_~]/u.test(text[offset - 1])) offset--;
  const modifier = text.slice(Math.max(0, offset - 16), offset).match(
    /(?:[不未没](?:应[该当]?|可[以能]?|允许|曾经?|需要|[有用得要宜能会必需须准许该肯])?再?|无[需须]?|非|仅|约|将近|几乎|至少|至多|最[多少]|并非|[<>＜＞≤≥≈±∓+＋−－-]|\b(?:(?:not|never|cannot|[a-z]+n['’]t)(?:[ \t]+ever)?|no|only|about|roughly|approximately|nearly|almost|at (?:most|least)))$/iu,
  )?.[0];
  // “合约要求”末尾的“约”属于名词。用前文分词区分独立“大约”“约”和词内用字。
  if (modifier === '约') {
    const lead = text.slice(Math.max(0, offset - 16), offset);
    const word = words.segment(lead).containing(lead.length - 1)?.segment;
    if (word && !/^(?:大|共)?约$/u.test(word)) return;
  }
  // “仅与……相差”仍逐字复述比较关系，只有直接限定读数时才把“仅”视为数值前缀。
  return modifier === '仅' && !leadingReading.test(text.slice(offset)) ? undefined : modifier;
}

const claimSuffix = /^[\p{Zs}\t*_~]*(?:[以之][内外上下]|左右|起|[％%‰‱])/u;

const han = /\p{Ideographic}/u;

/** 只跨过同一分句内配对完整的括注。未闭合或跨段落时保留原边界。 */
function noteLength(text: string) {
  if (!/^[（(]/u.test(text)) return 0;
  let depth = 0;
  for (let i = 0; i < Math.min(96, text.length); i++) {
    const ch = text[i];
    if (/[。！？!?\n]/u.test(ch)) break;
    if (ch === '（' || ch === '(') depth++;
    if ((ch === '）' || ch === ')') && --depth === 0) return i + 1;
  }
  return 0;
}

/** 只在辨认句型时略过成对的短括注，比较原话时仍保留其中的字词与数字。 */
function withoutShortNotes(text: string, pad = false) {
  let result = '';
  for (let i = 0; i < text.length;) {
    const length = text[i] === '(' || text[i] === '（' ? noteLength(text.slice(i)) : 0;
    if (length) {
      if (pad) result += ' '.repeat(length);
      i += length;
    } else result += text[i++];
  }
  return result;
}

/** “当功率低于 30 千瓦时”里的“时”引出结果，电量读数中的“时”属于单位。
 * 以同一处“时”为界，短引语和包含“时”的长引语必须得到一致的判断。 */
function timeCondition(text: string, at: number, unit: string, explicit = false) {
  // 仅核对引语自身时不借用后面的逗号。读到的“30 人时”本身可以是工时。
  const tail = text.slice(at, at + 6);
  if (!explicit && !/^时[\p{Ideographic}，,]/u.test(tail)) return false;
  // “功率（实测）”与“工时（预计）”的括注不改变前面的量纲。
  const local = text.slice(Math.max(0, at - 96), at);
  // 千分位逗号属于读数，与查找主语时使用同一条分句边界。
  const lead = withoutShortNotes(local).split(/[。！？!?\n]/u).at(-1)!.split(clauseBreak).at(-1)!;
  if (unit === '瓦') return lead.match(/功率|电量|能耗|电能|耗电/gu)?.at(-1) === '功率';
  if (unit !== '人' || /工时|耗工|人时|工作量|工作时间|[耗用]时|工期|人工用量|人力投入/u.test(lead)
    || /^时(?:[至到与及和或]|[以之][上下内外]|左右)/u.test(tail)) return false;
  if (/人数|来宾|观众|排队|申请|参与|参加|入场|注册|签到/u.test(lead) || personAction.test(lead)) return true;
  return !tail.startsWith('时的') && (/只有|如果|若|当(?!前|月|年)|一旦/u.test(lead)
    || (!explicit && /^时[，,才可就便则须需应必仍再将不]/u.test(tail)));
}

// 单值、区间和带误差的读数不能只按一端关联。两边都要求连接符紧邻数值，排除“到场”和“to pass”。
const spanOp = /[至到~～∼–—−－±∓-]|to\b|\\(?:pm|mp|sim)(?![a-z])/iu.source;
const numberStart = '(?:[+＋−－-][\\p{Zs}\\t]*)?[.．]?' + digit.source;
const readingValue = numberStart + digit.source + '*(?:[.,．]' + digit.source + '+)* *';
const leadingReading = new RegExp('^' + readingValue, 'u');
const rangeEnd = new RegExp('^(?:' + spanOp + ')[\\p{Zs}\\t]*' + numberStart, 'iu');
const readingModifier = new RegExp('(?:' + comparisons.source + '|' + comparisonSign.source
  + '|不满|超出|多过|接近|恰好|正好|恰为|\\bexactly)$', 'iu');
const divisionSlash = /[/／∕⁄]/u;
const unitConnector = '(?:' + divisionSlash.source + '|[·⋅])';
const unitContinuation = new RegExp(String.raw`^(?:${unitConnector}\s*|每|per\s+)[(（[【]?\s*[\p{L}\p{N}°℃℉]`, 'iu');
const rangeStart = new RegExp(digit.source + ' *([\\p{L}%％﹪٪‰‱℃℉°/／∕⁄·⋅]{0,16}) *(?:' + spanOp + ') *$', 'iu');

/** “超过 30 分即可通过”不能只截出“30 分即可通过”。区间的第二个值还可能带正负号。
 * 前一个数可省略单位。若写出来则应与引语的单位相同，不能跨过主语或“提到”等谓语。 */
function qualifiedReading(text: string, at: number, claim: string) {
  const value = leadingReading.exec(claim);
  if (!value) return false;
  const lead = text.slice(Math.max(0, at - 48), at).replace(/[\p{Zs}\t]+$/u, '');
  // “达到 3 分即可通过”仍给出相同门槛。“未达到”则改变条件，保留谓语前的否定。
  if (lead.endsWith('达到')) return !!beforeClaim(lead, lead.length - 2);
  // “以上”“除此之外”可直接引出后文，不能据此截掉后面的读数。
  if (readingModifier.test(lead) && !/[以之][内外上下]$/u.test(lead)) return true;
  const left = rangeStart.exec(lead);
  return !!left && (!left[1] || claim.startsWith(left[1], value[0].length));
}

const tolerance = /^(?:[±∓]|正负|\+ *\/ *[-−]|\\(?:pm|mp)) */u;
const toleranceLabel = /^(?:(?:允许|容许|最大|绝对|相对|预计)?(?:误差|公差)(?: *(?:范围|[上下]限))?|tolerance(?: range)?\b|margin of error\b) *(?:为|是|[：:])? *(?:大?约为? *)?/iu;
const toleranceWithin = /^(?:应|须|需)?(?:(?:控制|保持|限制)?在|介于|从) */u;
const limitSuffix = /^(?:以[上下]|[以之]?内|左右|范围内) *(?:$|[（(])/u;

function hasToleranceBound(suffix: string, claim: string) {
  const bounded = (text: string) => limitSuffix.test(text) || rangeEnd.test(text) || otherLimit.test(text);
  if (bounded(suffix)) return true;
  // “在 2 ℃ 以内”省略了比较符。只接受同量纲或相对误差，不能借“2 组内”“2 月内”补界限。
  const unit = suffix.match(/^[%％‰‱]/u)?.[0] ?? claim.match(/\p{N} *([^\p{N}，,。！？!?\n ]{1,16})$/u)?.[1];
  return !!unit && suffix.startsWith(unit) && bounded(suffix.slice(unit.length).trimStart());
}
const toleranceRelation = new RegExp('^(?:最[多少]|(?:应[该当]?|需|须|不能)?(?:' + comparisons.source
  + ')(?:或?等于)?|' + mathOperators.source + ') *', 'iu');
const otherLimit = new RegExp('^(?:' + spanOp + '|与|和) *' + readingValue, 'iu');

/** 数字和单位需能在原话中定位。比较符不在括号里重复，区间两端还可共用一个单位。 */
function namesEndpoint(claim: string, endpoint: string) {
  if (/^(?:本数|端点|边界值?|(?:上下|[上下])限|(?:上下|两个?|[上下左右])端点?)?$/u.test(endpoint)) return true;
  const reading = leadingReading.exec(endpoint);
  if (!reading) return false;
  const text = claim.replace(mathOperators, ' ');
  if (findStatement(text, endpoint) >= 0) return true;
  // “30 至 40 分（含 30 分）”只写了一次“分”。不能借图表编号或运费补齐单位。
  const unit = endpoint.slice(reading[0].length);
  const value = reading[0].trimEnd();
  const at = findStatement(text, value);
  if (!unit || at < 0) return false;
  const suffix = text.slice(at + value.length).trimStart();
  const other = suffix.match(otherLimit);
  return !!other && suffix.startsWith(unit, other[0].length);
}

const readingStop = new RegExp('[。！？!?\\n' + [...closingQuote.values()].join('') + ']|\\.(?!\\p{N})', 'u');

// “出处为 2024 年版”中的“为”只引出资料。先去掉出处说明里的日期和引导词，
// 再检查同一句剩余的数值关系。不能仅凭四位数字略过“2024 人”等实际测量。
const publicationNote = /出处|来源|数据源|参考|依据|所引|引文|页码|年版|^时间[为是]|\b(?:sources?|references?|edition)\b/iu;
const sourcePredicate = /(?:出处|来源|数据源|参考(?:资料|文献)?|依据|所引|引文|页码)的?[为是]|(?:^|\b)(?:source|reference) (?:is|was)\b/giu;

function separateReading(item: string, remaining: string) {
  if (!digit.test(remaining)) return false;
  const other = readingContext(item);
  if (!publicationNote.test(other)) return isNumericClaim(other);
  return isNumericClaim(readingContext(remaining).replace(timeMarkers, ' ').replace(sourcePredicate, ' '));
}

/** 括注可以列出多项条件；不带括号时只看紧邻读数的那一项，不跨句借用其他结论的限定。 */
function readingNote(text: string, length: number, claim: string) {
  // 端点的数值和单位按原话核实。出处内的逗号与页码不分隔条件，也不属于端点本身。
  const content = (length ? text.slice(1, length - 1) : text.slice(0, 96)).replace(inlineReferences, ' ');
  const note = length ? content : content.replace(/^(?:(?:[，,、；;：:]|——) *)?(?:[但且而] *)?/u, '')
    .split(readingStop, 1)[0];
  if (!note) return false;
  // “乙组均分（见表 2）在…”仍是独立读数。保留原位置，先核对同一层的完整分句。
  const plain = length ? withoutShortNotes(note, true) : note;
  // 出处可以跨过顿号和逗号。只在检查独立读数时略过，保留分句与内层括注的原位置。
  const readings = length ? plain.replace(sourceNumber, entry => ' '.repeat(entry.length)) : plain;
  let offset = 0;
  for (const part of plain.replace(/[、但且而]/gu, '，').split(clauseBreak, length ? undefined : 1)) {
    const start = offset;
    offset += part.length + 1;
    // 括注内外都可用“其中”引出条件。其他主语仍留给下方的端点检查。
    const item = part.trim().replace(/(\*\*|__)([^*_]+)\1/gu, '$2').replace(/^其中 */u, '');
    const label = item.replace(toleranceLabel, '');
    const rest = label === item ? item : label.replace(toleranceWithin, '');
    const bound = label === item ? item
      : rest.replace(toleranceRelation, op => comparisonOperator(op.trim()) ? '' : op);
    const value = bound.replace(tolerance, '');
    if (value !== item) {
      const number = leadingReading.exec(value);
      // “误差在 2 月重新计算”只说明时间。“在”之后还要有明确的比较、正负号或数值界限。
      if (number && (rest === label || value !== rest || hasToleranceBound(value.slice(number[0].length), claim))) return true;
    }
    if (/^(?:inclusive|exclusive)$/iu.test(item)) return true;
    const endpoint = item.match(/^(.*?)不?(?:包[含括]|含) *(.*)$/u);
    if (endpoint) {
      const first = endpoint[2].split(/[和与及]|(?=不?(?:包[含括]|含))/u, 1)[0].trim();
      if (namesEndpoint(claim, first.replace(/本身$/u, ''))) {
        // “下限含 30 分”“上下限均不含”指当前区间。“乙组含下限”另有主语。
        const subject = endpoint[1].trim().replace(/[均都皆]$/u, '').trimEnd();
        return namesEndpoint(claim, subject);
      }
    }
    if (!length) break;
    // “乙组温度为 40 ℃，误差 ± 2 ℃”的误差只属于乙组。图表编号不能当成另一条读数。
    if (separateReading(item, readings.slice(start, offset - 1))) return false;
    // 内层说明仅在当前分句没有另起读数时补查。每次递进都要去掉一对括号，总长不超过 96。
    if (plain === note) continue;
    for (let i = start; i < offset - 1;) {
      const tail = note.slice(i), nested = noteLength(tail);
      if (nested && readingNote(tail, nested, claim)) return true;
      i += nested || 1;
    }
  }
  return false;
}

// 英文的单位和量词前也会留空格。只让连接词、简短从句和计算中的谓语接在完整读数后面。
const englishConjunctions = new Set((
  'and or as to but for if when while whereas then so that which where whose who whether because since once unless until '
  + 'although though yet nor hence therefore thus instead again here there now already still otherwise'
).split(' '));
const englishConnectors = new Set([
  ...englishConjunctions,
  ...'we you they it this these those is are was were be being has have had do does did can could may might will would should must'.split(' '),
]);
const prepositionWord = /^(?:in(?:to|side)?|at|by|on(?:to)?|from|of|with(?:out|in)?|before|after|during|through(?:out)?|across|along|around|against|among|between|near|outside|under|using|given|according to)\b/iu;
const englishPreposition = new RegExp(prepositionWord.source + '[ \\t]+\\S', 'iu');
const formulaPredicate = /^(?:(?:hold|work|give|yield|return|make|produce|lead|mean|follow|remain|correspond|solve|become|result)s?|(?:impl|satisf)(?:y|ies))$/iu;

// 斜线两侧按同一分句边界判断。千分位、文献和括注中的逗号不截断陈述。
// 只整理用于识别句型的文字，原话、公式、名称和修订范围仍按原文核对。
const readingClauseBreak = new RegExp('[。！？!?\\n]|' + clauseBreak.source, 'u');
function readingContext(text: string, view?: ClaimProse, offset = 0) {
  // 先保留长度，对照可见原文里的句号位置，避免跨句取词，也不截断 [1, p. 2]。
  let plain = withoutShortNotes(text.replace(inlineReferences, ref => ' '.repeat(ref.length)), true);
  if (view) plain = readingNames(plain, view, offset);
  const periods = view?.periodBreaks;
  if (view && periods) {
    plain = plain.replace(/[.．][”’」』"')）\]]*/gu, (mark, at) =>
      periods.has(view.ends[offset + at + mark.length - 1]) ? '。' : mark);
  }
  return plain.replace(/ +/gu, ' ').replace(/(?<=\p{Ideographic}) | (?=\p{Ideographic})/gu, '').trim();
}

// 只用斜线紧邻的完整读数判断它能否分隔两项。变量、单位和算式仍可能是分母。
function adjacentReading(text: string, view?: ClaimProse, start = 0) {
  // “95% CI”或“95% 置信区间”的百分数修饰指标，后面仍需有独立的数值关系。
  const metric = transferMetric(text);
  const name = view ? readingNames(metric, view, start) : metric;
  const head = withoutShortNotes(name.replace(spacedReferences, '')).trimEnd()
    .replace(/^\p{N}+(?:[.．]\p{N}+)?[%％‰‱] */u, '');
  // “耗时 40 秒”“召回率提高了 40%”都有完整谓语，不要求读数前另有“为”或等号。
  if (!head && !hasComparisonOperator(text)) return isNumericClaim(text);
  if (head.length === 1 && !han.test(head)) return /^\p{Lu}$/u.test(head)
    && /^[%％‰‱]/u.test(text.slice(text.search(transferRelation)).replace(relatedValue, ''));
  if (!/^\p{L}[\p{L}\p{N} .．:：@_‐‑-]*$/u.test(head)
    || namedUnit.test(head) || measureWord.test(head) || measureNames().has(head)) return false;
  return isNumericClaim(text);
}

// “30 km/h 时耗时 40 秒”仍以分母起头。中文单位、量词和括号内的乘积
// 都要在去掉说明文字之前判定，不能借后面的谓语把单位拆开。
function denominatorLead(text: string) {
  const units = (value: string) => value.split(/[·⋅×*]/u).every(part => {
    const word = part.trim();
    return unitFactor.test(word) || namedMeasure.test(word) || measureWord.test(word) || measureNames().has(word);
  });
  const length = noteLength(text);
  if (length) return units(text.slice(1, length - 1));
  // “小时”自身含有“时”。逐个检查紧邻的分界，不能只取第一个字。
  for (const { index, 0: marker } of text.slice(0, 32).matchAll(/[以之]?[时的后前上下内外]|\b[a-z]+\b/giu)) {
    if (index && (han.test(marker) || englishConjunctions.has(marker.toLowerCase()) || prepositionWord.test(marker))
      && units(text.slice(0, index))) return true;
  }
  return false;
}

function completeClaim(view: ClaimProse, end: number, claim: string, tokens: Intl.Segments, boundary: number) {
  const { text } = view;
  const last = preceding(text, end);
  // 修订稿仍带有中文排版空白与强调标记。和原稿的可见文字一样检查紧跟读数的单位。
  let next = end;
  while (next < text.length && /[\p{Zs}\t]/u.test(text[next])) next++;
  if (boundary > end) next = boundary;
  // 英文单位也可能由空格分开，不能把读数单独截出。连接后文的介词和连词保留词界。
  if ((digit.test(last) || han.test(last)) && /\p{Script=Latin}/u.test(text[next] ?? '')) {
    const tail = text.slice(next);
    const word = tail.match(/^[a-z]+\b/iu)?.[0].toLowerCase();
    // “30 in.”可表示英寸，只有后面还有宾语时才把 in 当介词。
    return !!word && (englishConnectors.has(word) || englishPreposition.test(tail) || formulaPredicate.test(word));
  }
  // 复合单位的分母也决定读数。原文就有和修订时补入的情形共用这一处判断。
  if (unitContinuation.test(text.slice(next))) {
    // 斜线也可分隔两条完整陈述。后一项有自己的指标和数值关系时也可以另起读数。
    if (!divisionSlash.test(text[next])) return false;
    const metric = claimMetric(claim);
    // “甲组温度为 30 ℃ / 乙组（第 2 轮）温度为 31 ℃”中，允许组名与指标之间有说明。
    // 这里只检测斜线后是否另起读数，名称与班号仍从未删节的原文定位。括号里的数字不作读数。
    const segment = text.slice(next + 1).split(/[。！？!?\n]/u, 1)[0];
    const nextReading = segment.trimStart();
    if (denominatorLead(nextReading)) return false;
    if (metric && transferMetric(nextReading) === metric) return true;
    const right = readingContext(segment, view, next + 1);
    const model = right.slice(0, 96).match(/^([^，,；;。！？!?\n()（）/／∕⁄]+?)[，,]/u)?.[1].trimEnd();
    const group = right.match(/^[^，,；;。！？!?\n()（）/／∕⁄]{1,64}?[班组队]/u)?.[0]
      ?? (model && /[A-Z]/u.test(model) && model.match(numberedModel)?.index === 0 ? model : '');
    const tail = group ? right.slice(group.length) : right;
    // 只略过紧邻的轮次，如“甲组在本月，…”或“本月，甲组…”。不能越过 km/h 的 h。
    const reading = group && (/^[（(，,]/u.test(tail) || startsTime.test(tail)) ? skipIntro(tail, claim)
      : startsTime.test(right) ? skipIntro(right, claim) : right;
    const rest = reading.split(readingClauseBreak, 1)[0].split(/[、/／∕⁄|｜]/u, 1)[0].trimStart();
    // “30 km/h 和速度低于 40 km”中的 h 仍是分母，不能从后项借来指标和谓语。
    const prefix = rest.split(readingListBreak, 1)[0].trimEnd();
    if (prefix.length < rest.length && (!prefix || measureWord.test(prefix) || measureNames().has(prefix)
      || /^[\p{Script=Latin}\p{N}]+$/u.test(prefix))) return false;
    if (adjacentReading(rest) && (!hasComparisonOperator(claim) || adjacentReading(claim, view, end - claim.length))) return true;
    const at = rest.indexOf(metric);
    if (at > 0 && variableHead.test(metric) && coefficientBefore.test(rest.slice(0, at))) return false;
    return metric ? at >= 0 && digit.test(rest.slice(at + metric.length)) && isNumericClaim(rest)
      : readingPattern(rest).includes(readingPattern(claim));
  }
  // “mg kg⁻¹”用幂表示复合单位，不能把其中的 mg 当成完整的量。
  if (next > end && unitPower.test(text.slice(next))) return false;
  const tail = text[next];
  // “30 万”仍是数量，“30 万千瓦”也不能截断“30 万千瓦时”。先取数量级，再比对单位剩余部分。
  const unit = claim.match(/\p{N}\s*(\p{Ideographic}*)$/u)?.[1].replace(/^[十百千万亿兆]+/u, '');
  if (unit === '人时' || unit === '瓦时') {
    // 引语自身已指明人数或功率时，完整照录这条条件仍应关联。不能借另一句话中的“时”补成复合单位。
    if (timeCondition(text, end - 1, unit[0]) && !timeCondition(claim, claim.length - 1, unit[0], true)) return false;
  }
  const bare = digit.test(last) || unit === '';
  if (bare && /[\p{S}%％﹪٪‰‱]/u.test(tail ?? '')) return false;
  if (!tail || /[\s\p{P}]/u.test(tail)) return true;
  if (!han.test(tail)) return next !== end;
  end = next;
  // 完整的工时、能耗等单位不能截断。人后接“时才……”时，“时”引出条件。
  if (unit) {
    const full = unit + text.slice(end, end + 16);
    // 完整单位后再次出现“时”是条件边界，兼容“30 万千瓦时 时电价不变”。
    if (tail === '时' && ((unit.endsWith('时') && measureNames().has(unit))
      || timeCondition(text, end, unit))) return true;
    for (const name of measureNames()) {
      if (name.length > unit.length && full.startsWith(name)) return false;
    }
  }
  // 百分比已有单位。其余断言统一检查紧随的单位，不要求后文是预先列出的中文连词。
  if (/[%％﹪٪‰‱]/u.test(last) || tail === '的') return true;
  if (tail === '时' && startsDigit.test(text.slice(end + 1))) return false;
  const word = (tokens ?? words.segment(text)).containing(end);
  if (word?.index !== end) {
    // “元/人 才可……”省略排版空白后会被切成“人才”。只有量词后紧接明确的条件才跨过分词。
    return measureWord.test(last) && (conditionWord.test(tail) || /^[方就便会]/u.test(tail));
  }
  // 按完整词核对，不能把“分析”或“本身”截成“分”或“本”。
  return !bare || !followedByMeasure(text, end, word.segment);
}

interface FormulaScope { value: string; parsed?: ReturnType<typeof formulaInfo> }
type ClaimProse = ReturnType<VerificationExcerpts['prose']>['comparable'] & {
  periodBreaks?: Set<number>;
  insideFormula?: Uint8Array;
  formulas?: Map<number, FormulaScope>;
};

/** 原话逐字相同后，仍须区分 x=3^2+1 和 x=3^{2+1}。按阅读器实际运算树记下每个参数的边界，
 * 不比较字体、样式或冗余分组，也不计算公式。只在局部恢复中按需检查。 */
function formulaInfo(value: string) {
  try {
    const markup = katex.renderToString(texForRendering(value), {
      output: 'mathml', throwOnError: true, trust: false, strict: 'ignore', maxExpand: 1000, maxSize: 100,
    });
    const root = createDocument(markup).querySelector('math > semantics')?.firstElementChild;
    if (root) {
      // 比较命令有多种拼法。复用同一棵 MathML 树检查读者看到的运算符，不把文本参数当成比较。
      const comparison = Array.from(root.querySelectorAll('mo')).some(op => {
        const sign = op.textContent ?? '';
        return comparisonSign.test(sign)
          && !rangeTilde(sign, op.previousElementSibling?.textContent ?? '', op.nextElementSibling?.textContent ?? '');
      });
      const shapes: Array<[string, number[]]> = [];
      let cursor = 0;
      const visit = (node: Element) => {
        if (node.localName === 'mspace') return;
        if (!node.children.length) {
          cursor += (node.textContent ?? '').trim().length;
          return;
        }
        const ends = [cursor];
        for (const child of Array.from(node.children)) {
          visit(child);
          ends.push(cursor);
        }
        if (/^m(?:s(?:ub|up|ubsup|qrt)|frac|root|under|over|underover|multiscripts)$/u.test(node.localName)) {
          shapes.push([node.localName, ends]);
        }
      };
      visit(root);
      return { shape: shapes.length ? JSON.stringify(shapes) : '', comparison };
    }
  } catch {
    // 不能判明结构时，只有同一份公式源码可以匹配。
  }
  return { shape: value, comparison: false };
}

function claimFormula(view: ClaimProse, at: number, length: number) {
  let comparison = false;
  if (!view.formulas?.size) return { shape: '', comparison };
  const found: Array<[number, string]> = [];
  for (let i = at; i < at + length; i++) {
    const formula = view.formulas.get(i);
    if (!formula) continue;
    const parsed = formula.parsed ??= formulaInfo(formula.value);
    const { shape } = parsed;
    comparison ||= parsed.comparison;
    if (shape) found.push([i - at, shape]);
  }
  return { shape: found.length ? JSON.stringify(found) : '', comparison };
}

// 共享断言比较时合并读数、单位和公式运算符旁的排版空白，保留英文词界、数字分组及每个字的原稿坐标。
const unitSymbol = /(?:[%％﹪٪‰‱℃℉°]|(?:[YZEPTGMkhdcmµμnpu]?(?:m|g|s|h|L|l|V|A|W(?: ?h)?|Hz|Pa|J|N|B|bit|mol|K|Ω)|min|dB|rpm|ft|mph|lb|oz|day|d)(?![\p{Script=Latin}_]))/u;
const power = /(?:[⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+|\^[{(]?[+−-]?\d+[)}]?)/u;
const unitPower = new RegExp('^' + unitSymbol.source + ' ?' + power.source, 'u');
const factor = unitSymbol.source + '(?: ?' + power.source + ')?';
const unitFactor = new RegExp('^' + factor + '$', 'u');
// 括号也是单位的一部分，只剔除已识别因子之间的横向排版空格，保留括号本身。
const nextFactor = ' ?' + unitConnector + ' ?(?:[(（\\[【] ?)?' + factor + '(?: ?[)）\\]】])?';
const measurement = new RegExp('\\p{N} ?' + factor + '(?:' + nextFactor + ')*'
  + '|(?<!\\p{Script=Latin})' + unitSymbol.source + ' ?' + power.source, 'gu');

const formulaOperator = new RegExp(mathOperators.source + '|[+−*/×÷^_-]', 'gu');

// 只略过运算符相邻的排版空白，指标既可能是中文名称、缩写，也可能是函数或含脚标的表达式。
const plainTerm = /[\p{L}\p{M}\p{N}%％‰‱℃℉°.()[\]{}（）【】|⅀∑∞]/u.source;
// 除法还可能是两项完整读数的分隔，单独核对。两端与普通算式的空格归一共用运算符。
const arithmeticOp = /[+＋﹢∔−－﹣±∓＊*∗×÷·⋅∙^_-]/u;
const plainArithmetic = new RegExp(arithmeticOp.source + '|' + divisionSlash.source, 'u');
const plainCalculation = new RegExp('(?<!' + plainTerm + ')' + plainTerm + '+'
  + '(?: ?(?:' + comparisonSign.source + '|' + plainArithmetic.source + ')+ ?(?:[+−-] ?)?' + plainTerm + '+)+'
  + '| ?' + comparisonSign.source + '+ ?(?:[+−-] ?)?', 'gu');

function claimProse(source: ReturnType<VerificationExcerpts['prose']>): ClaimProse {
  const { mathSpaces, mathRanges } = source;
  const view = claimWords(source);
  const omitted = new Set<number>();
  // “（± 2 ℃）”与“（±2℃）”保留相同的读数。普通括注与数字分组的空格不动。
  for (const pattern of [measurement, / ?(?:[（(] *)?[±∓] *(?=[.．]?\p{N})/gu]) {
    for (const { index, 0: match } of view.text.matchAll(pattern)) {
      for (let i = 0; i < match.length; i++) if (match[i] === ' ') omitted.add(index + i);
    }
  }
  // 普通算式可能被单位前的空格分开。“30 g + 2 g”中的“g + 2”承接上一个读数。
  // 只收拢比较式、单位续接和两端都有数值的运算，保留英文词界和数字分组。
  let formula = 0;
  for (const { index, 0: expression } of view.text.matchAll(plainCalculation)) {
    if (!expression.includes(' ')) continue;
    let from = 0;
    if (!omitted.has(index - 1) && !hasComparisonOperator(expression)) {
      // 主语后的负号可能与算式一起被读到。从首个数起检查，不能把它当成两数之间的运算符。
      from = expression.search(digit);
      if (from < 0) continue;
      const op = expression.slice(from).search(plainArithmetic);
      if (op < 0 || !digit.test(expression.slice(from + op + 1))) continue;
    }
    while (formula < mathRanges.length && mathRanges[formula].end <= view.starts[index]) formula++;
    if (mathRanges[formula] && mathRanges[formula].start < view.ends[index + expression.length - 1]) continue;
    for (let i = from; i < expression.length; i++) if (expression[i] === ' ') omitted.add(index + i);
  }
  if (mathSpaces.size) {
    // 只略过公式内可省的空白。命令名后的英文字母仍须分隔。
    const omit = (i: number) => {
      if (view.text[i] === ' ' && mathSpaces.has(view.starts[i])) omitted.add(i);
    };
    for (const { index, 0: op } of view.text.matchAll(formulaOperator)) {
      omit(index - 1);
      const end = index + op.length;
      if (!op.startsWith('\\') || !/[a-z]/iu.test(view.text[end + 1] ?? '')) omit(end);
    }
  }
  // 严格摘录用分隔括号保留分子与分母的边界。这里由 MathML 核实参数范围，
  // 因此只在公式内部略过这些分隔符及其排版空白，保留数字分组和文本参数。
  let cursor = 0;
  for (const { start, end, value } of mathRanges) {
    const structured = /\\(?:[cdt]?frac|[dt]?binom|sqrt)(?![a-zA-Z])/u.test(value);
    while (cursor < view.starts.length && view.starts[cursor] < start) cursor++;
    for (; cursor < view.starts.length && view.starts[cursor] < end; cursor++) {
      const ch = view.text[cursor];
      if ((structured && (ch === '{' || ch === '}'))
        || (ch === ' ' && mathSpaces.get(view.starts[cursor]) === 'argument')) omitted.add(cursor);
    }
  }
  const prose = omitted.size ? {
    text: view.text.replace(/[ {}]/g, (ch, i) => omitted.has(i) ? '' : ch),
    starts: view.starts.filter((_, i) => !omitted.has(i)),
    ends: view.ends.filter((_, i) => !omitted.has(i)),
  } : view;
  // 汉字前的空格会被折叠。先按可见原文定位句号后的空白，保留模型名、版本和小数内部的点。
  let periodBreaks: Set<number> | undefined;
  for (const { index, 0: mark } of source.text.matchAll(/[.．][”’」』"')）\]]*(?=\s)/gu)) {
    // 句首的大写首字母可能是名称的一部分，如 A. Smith、U.S. Model。
    if (mark.length === 1 && /(?:^|[.．。！？!?：:；;，,/／∕⁄”’」』"'\n])\s*(?:\p{Lu}[.．])+$/u
      .test(source.text.slice(Math.max(0, index - 32), index + 1))) continue;
    (periodBreaks ??= new Set()).add(source.ends[index + mark.length - 1]);
  }
  if (!mathRanges.length) return periodBreaks ? { ...prose, periodBreaks } : prose;
  // 按原公式节点一次映射出不可截断的位置。x=30-1 和 x=30! 都不能截成 x=30。
  const insideFormula = new Uint8Array(prose.text.length);
  const formulas = new Map<number, FormulaScope>();
  const bySource = new Map<string, FormulaScope>();
  let at = 0;
  for (const { start, end, value } of mathRanges) {
    while (at < prose.starts.length && prose.starts[at] < start) at++;
    let from = at;
    while (at < prose.starts.length && prose.starts[at] < end) at++;
    let to = at;
    while (from < to && /\s/u.test(prose.text[from])) from++;
    // 公式末尾常带句读，半角叹号则是阶乘。
    while (from < to && /[\s。！？.?；;，,：:、…]/u.test(prose.text[to - 1])) to--;
    if (to > from + 1) insideFormula.fill(1, from + 1, to);
    if (from < to && /[_^\\]/u.test(value)) {
      // 同一篇里反复出现的原式只核实一次。
      const formula = bySource.get(value) ?? { value };
      bySource.set(value, formula);
      formulas.set(from, formula);
    }
  }
  return { ...prose, periodBreaks, insideFormula, formulas };
}

function claimMetric(claim: string) {
  const metric = transferMetric(claim);
  if (metric) return metric;
  return claim.slice(0, claim.search(digit)).replace(comparisons, '')
    .replace(mathOperators, op => comparisonOperator(op) ? '' : op).replace(/[+−-]\s*$/u, '').trim();
}

/** 隐去数值和比较符仅供查找另一处修订，不能据此将不同的原话关联在一起。 */
function readingPattern(text: string) {
  return text.replace(numericLiteral, '\uFFFC')
    .replace(mathOperators, op => comparisonOperator(op) ? '\uFFFB' : op)
    .replace(comparisons, '\uFFFB').replace(/\uFFFB+/g, '\uFFFB');
}

// 组名和读数之间的图表出处可以用逗号隔开，只有完整编号可略过。
function isReferenceAside(value: string) {
  return /[图表]/u.test(value) && /^(?:详见|参见|见)?附?$/u.test(value.trim().replace(noteIndex, ''));
}

// 日期可在括注前后。逐次跳过确定的前言，遇到独立读数或真正的指标就停止。
function afterOwner(text: string, claim?: string) {
  while (text && (!claim || !text.startsWith(claim))) {
    text = text.replace(afterNameReferences, '');
    // 保留括注后的原始空格，以便继续识别年份或表号之后的出处。
    const tail = text.trimStart(), length = noteLength(tail);
    if (length && labelNote(tail.slice(1, length - 1))) {
      text = tail.slice(length);
      continue;
    }
    const aside = text.match(/^[，,]([^，,。！？!?；;\n]{1,94})[，,]/u);
    const rest = aside && isReferenceAside(aside[1]) ? text.slice(aside[0].length) : skipIntro(text, claim);
    if (rest.length >= text.length) break;
    text = rest;
  }
  return text;
}

/** 名称也可能出现在指标里，如 A: Accuracy、BERT: BERTScore。
 * 按名称词界定位，再从它末尾读完整指标。相邻的同名片段不截断读数。
 * 只取原话长度及紧邻的修饰语，不为每次命中反复扫描整个段尾。 */
function* ownerReadings(text: string, owner: string, statement: string) {
  for (let at = findStatement(text, owner); at >= 0; at = findStatement(text, owner, at + owner.length)) {
    const tail = afterOwner(text.slice(at + owner.length), statement);
    yield { from: Math.max(0, at - 96), start: text.length - tail.length, reading: tail.slice(0, statement.length + 96) };
  }
}

function additionalReading(before: string, after: string, statement: string, owner = '') {
  // 有多个原位置时，先按主语的原文字面定位，再略过数值。“第 1 组”和“第 2 组”不能合成一组。
  const parts = (text: string) => owner
    ? Array.from(ownerReadings(text, owner, statement), ({ reading }) => readingPattern(reading))
    : [readingPattern(text)];
  const count = (values: string[], key: string) => owner
    ? values.filter(value => value.startsWith(key)).length : values[0].split(key).length - 1;
  const needle = readingPattern(statement), left = parts(before), right = parts(after);
  if (count(right, needle) > count(left, needle)) return true;
  // 原来有明确的主语或指标时，去掉比较词也可能改了原话，例如“相差不到 3 分”改为“相差 4 分”。
  // 若只剩下孤立的数值或单位，不能凭它推定另一条修订。
  const operator = needle.lastIndexOf('\uFFFB');
  if (operator < 0 || !/\p{L}/u.test(owner + needle.slice(0, operator))) return false;
  const strip = (value: string) => value.replaceAll('\uFFFB', '');
  const bare = strip(needle);
  return count(right.map(strip), bare) > count(left.map(strip), bare);
}

// 只按紧邻的计算方式区分指标，如“相对误差”和“误差”。前面还可以有班名、轮次等实际主语。
const metricQualifier = /(?:相对|绝对|平均|加权|均方根?|标准化|归一化|对数|交叉熵|\b(?:relative|absolute|average|mean|weighted|normalized|standardized|log|cross-entropy) ?)$/iu;
const metricVerb = '(?:[是为]|\\b(?:is|was)|' + comparisons.source + ')';
const metricRelation = new RegExp(metricVerb + '(?= *' + numberStart + ')', 'iu');

function namedReading(claim: string) {
  if (!/^\p{L}/u.test(claim)) return false;
  // 只找本分句的数值关系，不推断名称的格式。f(x,y)、Recall@10 和带译名的指标都保留原文匹配。
  const start = claim.replace(/[（(][^()（）\n。！？!?]{0,94}[）)]/gu, ' ')
    .split(/[。！？!?；;：:\n]|(?<!\p{N})[，,]|[.．，,](?!\p{N})/u, 1)[0];
  return hasComparisonOperator(start) || metricRelation.test(start) || statedProportion.test(start)
    || measuredValue.test(start) || statedRange.test(start);
}

// 普通正文里 √x、πx 和 30π 没有显式乘号，按完整码点识别数学字母。
const mathFactor = /(?:[√∛∜∂∇∏∐∑∫-∳\p{Script=Greek}]|(?=\p{L})\p{Math})/u.source;
const factorBefore = new RegExp(mathFactor + '[ \\t]*$', 'u');
const factorAfter = new RegExp('^[ \\t]*' + mathFactor, 'u');
const variableHead = new RegExp('^(?:' + mathFactor + '|\\p{Script=Latin}(?!\\p{Script=Latin}))', 'u');
const coefficientBefore = new RegExp(
  String.raw`(?:^|[为是]|[^\p{L}\p{N}])(?:\p{N}+!*|\p{Script=Latin}|${mathFactor})(?:${power.source}|\^[a-zA-Z])?[ \t]*$`, 'u',
);
const functionBefore = new RegExp(
  /(?:^|[^\p{Script=Latin}])(?:(?:arc)?(?:sin|cos|tan|cot|sec|csc)h?|exp|ln|lg|log)/iu.source
  + '(?:_?\\d+|[₀-₉]+|' + power.source + ')?[ \\t]*$', 'iu',
);
const groupSuffix = new RegExp('(?:' + power.source + '|\\^[a-zA-Z]|!+|[₀-₉]+)[ \\t]*$', 'u');
const factorPairs = new Map<string, string>([
  ['(', ')'], ['（', '）'], ['[', ']'], ['［', '］'], ['{', '}'], ['⌊', '⌋'], ['⌈', '⌉'],
  ['|', '|'], ['｜', '｜'], ['∣', '∣'], ['‖', '‖'], ['∥', '∥'],
]);
const reversePairs = new Map([...factorPairs].map(([a, b]) => [b, a]));
const mathWithin = new RegExp(mathFactor + '|\\p{N} *\\p{Script=Latin}(?!\\p{Script=Latin})'
  + '|[\\p{N}\\p{L}](?:' + power.source + '|[!₀-₉])', 'u');

const singleOperand = /^(?:[+＋−－-]?[.．]?\p{N}+(?:[.．,]\p{N}+)*|[\p{Script=Latin}\p{Script=Greek}]|∞)$/u;
const enclosedTerm = /^(?:[\p{Script=Latin}\p{Script=Greek}]+\s*)?[(（\[{]/u;
const equationNumber = /^(?:[a-z][.．])?\p{N}+(?:[.．]\p{N}+)*$/iu;
const referenceNumbers = /\p{N}+(?:[ \t]*[，,、;；–—-][ \t]*\p{N}+)*/u.source;
// 页码、章节或图表编号可在方括号内外。只认有标志和编号的定位信息。
const locatorLabel = /(?:§§?|(?:pp?|sec(?:tion)?s?|ch(?:aps?|apters?)?|fig(?:ure)?s?|eq(?:uation)?s?|vols?|app(?:endix)?|para(?:graph)?s?|tables?)[.．]?)/u.source;
// 单字母页码不能截取英文单词。“[1] per kg”里的 per 仍引出单位。
const locatorIndex = /(?:\p{N}+(?:[.．–—-]\p{N}+)*(?: *[,，] *\p{N}+)*|[a-z](?![a-z]))/u.source;
// 同层分句前识别完整出处。“第 2、3 页”和“图 1 和 2”都可共用一个标志。
const sourceIndex = /(?:[a-z][.．]?)?\p{N}+(?:[.．]\p{N}+)*(?:[a-z](?![a-z]))?/u.source;
const sourceJoin = /(?:[，,、至到与和及或~～∼‐‑‒–—−－/／&-]|以及|and|or|to|through)/u.source;
const sourceUnit = /[图表页章节卷段行版期册]/u.source;
// 前置标志后续的裸编号必须仍是列表项，不能吃掉“图 1，40 人晋级”里的读数。
const indexEnd = '(?= *(?:$|[；;：:的中所等号]|为(?:准|(?:数据)?来源)|' + sourceJoin + '))';
const sourceNumber = new RegExp('(?:[图表]|文献|附录|编号|(?<![a-z])(?:' + locatorLabel
  + '|pages?|refs?\\.?)) *[-－]? *' + sourceIndex + '(?: *' + sourceJoin + ' *' + sourceIndex + indexEnd + ')*'
  + '|(?:第|(?:出处|来源|页码)[是为在]|见) *' + sourceIndex + '(?:' + sourceUnit + '? *' + sourceJoin
  + ' *(?:第 *)?' + sourceIndex + ')* *' + sourceUnit, 'giu');

const referenceLocator = '(?: *[，,;；:：] *| +)' + locatorLabel + ' *' + locatorIndex;
const referenceEntry = referenceNumbers + '(?:' + referenceLocator + ')*';
const referenceList = new RegExp('^' + referenceEntry + '$', 'iu');
// 方括号已按层配对。相邻文献允许逗号和范围连接号，保留“[1]-[2]”中的减号。
const numberedReference = '[\\[［] *' + referenceEntry + ' *[\\]］](?:' + referenceLocator + ')*';
const referenceAtStart = new RegExp('^' + numberedReference, 'iu');
const referenceSequence = numberedReference + '(?: *(?:[，,、;；–—] *)?' + numberedReference + ')*';
const inlineReferences = new RegExp(referenceSequence, 'giu');
const referencesAtStart = new RegExp('^' + referenceSequence, 'iu');
const locatorsAtStart = new RegExp('^(?:' + referenceLocator + ')+', 'iu');
const sourceLead = /(?:文献|资料|来源|\b(?:reference|ref|source)\.?)[，,：: \t]*$/iu;
const noteWords = /(?:^|[ \t,;])([a-z]{2,})(?=[. \t,;]|$)/giu;
const namedUnit = new RegExp('^' + unitSymbol.source + '$', 'u');

type CompactName = (inner: string, offset: number, name: string) => boolean;

// 展平算式时会略去空格。型号中的连接号和规格斜线须在可见原文中也紧邻两侧字符。
function compactName({ starts, ends }: ClaimProse, at: number, name: string) {
  for (const { index } of name.matchAll(/[-‐‑_./]/gu)) {
    const pos = at + index;
    if (ends[pos - 1] !== starts[pos] || ends[pos] !== starts[pos + 1]) return false;
  }
  return true;
}

const modelSize = /(?<![a-z\d_.‐‑-])([a-z][a-z\d]+)(?:[-‐‑_][a-z\d]+)+\/\d+(?![\d.])/giu;

// ViT-B/16 内的斜线属于型号，只在判断句型时视作连接符。原话与名称比较仍用原文。
function readingNames(text: string, view: ClaimProse, offset: number) {
  return text.replace(modelSize, (name, head, at) =>
    /[A-Z]/u.test(head) && compactName(view, offset + at, name) ? name.replace('/', '_') : name);
}

// 型号、文献和页码可以混排。只在括注逐项读完时排除它，页码范围的横线不参与型号的间距检查。
function sourceNote(inner: string, compact?: CompactName) {
  let rest = inner;
  while (rest) {
    const ref = rest.match(referenceAtStart);
    if (ref) rest = rest.slice(ref[0].length);
    else {
      const label = rest.match(/^([a-z][a-z\d]+)(?:(?:[-‐‑_][a-z\d]+(?:\.\d+)*)+(?:\/\d+)?)?/iu);
      if (!compact || !label) return false;
      const [name, head] = label;
      if (inner === head || !/[A-Z]/u.test(head) || functionBefore.test(head) || namedUnit.test(head)
        || !compact(inner, inner.length - rest.length, name)) return false;
      rest = rest.slice(name.length).replace(locatorsAtStart, '');
    }
    if (!rest) return true;
    // 型号后可紧跟方括号。ASCII 减号、显式运算和孤立分隔符不能充当连接符。
    const sep = rest.match(/^(?: *[，,、;；–—] *| +|(?=[\[［]))/u);
    if (!sep) return false;
    rest = rest.slice(sep[0].length);
  }
  return false;
}

const labelBefore = /(?:\b(?:model|group|class|case|variant|version|sample|trial|experiment|example|figure|fig\.?|table|equation|eq\.?|step|section|row|column)[ \t]+|(?:模型|组别|实验|版本|图|表) *(?=[a-z\p{N}]))[\p{L}\p{N}]+(?:[-‐‑.．]\p{N}+)*[ \t]+$/iu;
const numberedModel = /(?<![a-z\d_.‐‑-])(([a-z][a-z\d]+)(?:[-‐‑_./][a-z\d]+)+)$/iu;
const modelVersion = /(?<![a-z\d_])([a-z][a-z\d]+) +v?\d+(?:[.．]\d+)*$/iu;
const releaseNote = / *[（(] *(?:(?:19|20)\d{2}|(?:v(?:ersion|er\.?)?|版本) *\d+(?:[.．]\d+)*) *[)）]$/iu;
const equationIntro = /^(?:let|set|assume|suppose|take|consider|obtain|compute|simplify|calculate|evaluate|multiply|divide|substitute|derive|plus|minus|times|over|equal)s?$/iu;
const trailingReferences = new RegExp(' *' + referenceSequence + '$', 'iu');
// 两段文献编号可以不同。名称外的参考文献有空格边界，不能删去 A[1] 的下标。
const spacedReferences = new RegExp(' +' + referenceSequence, 'giu');
const nameReferences = new RegExp(' +' + referenceSequence + ' *$', 'iu');
const afterNameReferences = new RegExp('^ +' + referenceSequence + ' *', 'iu');

/** 只在等式两边已有的短窗口中检查相邻括号。括号内要有运算，或括号本身属于根式、函数或绝对值。 */
function groupedFactor(text: string, before: boolean, reading?: { formulaEnd: boolean; cited: boolean; compact: CompactName; numerator?: boolean }): boolean {
  const pairs = before ? reversePairs : factorPairs;
  const other = before ? factorPairs : reversePairs;
  const edge = before ? text.replace(groupSuffix, '').replace(/[ \t]+$/u, '') : text.replace(/^[ \t]+/u, '');
  const side = edge.replace(/\|\|/gu, '‖');
  const at = before ? side.length - 1 : 0;
  const first = pairs.get(side[at]);
  if (!first) return false;
  const stack = [first];
  const step = before ? -1 : 1;
  for (let i = at + step; i >= 0 && i < side.length; i += step) {
    const ch = side[i];
    if (ch === '\n') break;
    if (ch === stack.at(-1)) {
      stack.pop();
      if (stack.length) continue;
      const inner = (before ? side.slice(i + 1, at) : side.slice(1, i)).trim();
      if (han.test(inner) || !/[\p{L}\p{N}∞]/u.test(inner)) return false;
      // “分 [1]”的空格可能已折叠，不能靠间距判断出处。保留显式运算和后续因子。
      const prefix = before ? side.slice(0, i) : '';
      // 明确的乘除或加减号后仍可有括号因子，不能把 2 × (2024) 当成年份说明。
      if (before && (singleOperand.test(inner) || reading?.numerator) && (leftOperation.test(prefix) || leftDivision.test(prefix))) return true;
      // 分隔符左项另需有自己的谓语或比较符。“均值=40 (GPT-4)”的值不是前置系数。
      const compact = functionBefore.test(prefix) || (!reading?.numerator && coefficientBefore.test(prefix)) ? undefined : reading?.compact;
      const note = /[（(）)]/u.test(side[at]) ? sourceNote(inner, compact)
        : !before && /[\[［]/u.test(side[at]) && referenceList.test(inner);
      if (note && (before || reading)) return !before && continuesCalculation(side.slice(i + 1));
      // “Table 1-2”和“A/B test”的连字符和斜线不表示运算。函数名和单位本身仍保留。
      if (inner.match(datedIntro)?.[0] === inner) return false;
      for (const { index, 0: match, 1: word } of inner.matchAll(noteWords)) {
        if (functionBefore.test(word) || namedUnit.test(word)) continue;
        const prev = inner.slice(0, index).trimEnd().at(-1), next = inner.slice(index + match.length).trimStart()[0];
        if (!plainArithmetic.test(prev ?? '') && !plainArithmetic.test(next ?? '')) return false;
      }
      if (!before) {
        // 只在公式节点之外略过式号，后面仍有运算时保留括号因子。
        if (reading?.formulaEnd && /[（(]/u.test(side[at]) && !continuesCalculation(side.slice(i + 1))
          && (equationNumber.test(inner) || (reading.cited && /^\p{N}+[a-z]$/iu.test(inner)))) return false;
        if (singleOperand.test(inner)) return true;
      }
      if (/(?:[图表]|编号|文献|\b(?:table|fig(?:ure)?\.?)) *$/iu.test(prefix)) return false;
      return first === side[at] || /[⌊⌈⌋⌉]/u.test(first) || plainArithmetic.test(inner) || mathWithin.test(inner)
        || enclosedTerm.test(inner)
        || factorBefore.test(prefix) || functionBefore.test(prefix) || coefficientBefore.test(prefix)
        || (before && groupedFactor(prefix, true));
    }
    const match = pairs.get(ch);
    if (match) stack.push(match);
    else if (other.has(ch)) break;
  }
  return false;
}

// 两边都保留相邻操作数。斜线要另行区分完整读数的分隔。
const operandEnd = /[\p{L}\p{N})）\]］}⌋⌉|｜∣‖∥!∞]/u.source;
const operandAtEnd = new RegExp(operandEnd + '$', 'u');
const texOperation = /\\(?:times|cdot|div|pm|mp)/u.source;
const rightOperation = new RegExp(String.raw`^[ \t]*(?:(?:${plainArithmetic.source})+|${texOperation})[ \t]*`, 'u');
const leftOperation = new RegExp(String.raw`${operandEnd}[ \t]*(?:[=＝]|${arithmeticOp.source}|${texOperation})[ \t]*$`, 'u');
const leftDivision = new RegExp(String.raw`${operandEnd}[ \t]*${divisionSlash.source}[ \t]*$`, 'u');
const factorialOperation = new RegExp(
  String.raw`^[ \t]*!+[ \t]*(?:[=＝]|${plainArithmetic.source}|${texOperation}|[(（] *(?:即?(?:\p{N}+的)?阶乘|(?:double )?factorial) *[)）])`, 'iu',
);

function continuesCalculation(tail: string) {
  const rest = tail.trimStart();
  if (!rest) return false;
  return rightOperation.test(rest) || variableHead.test(rest)
    || /^(?:\p{N}|[⁺⁻₀-₉])/u.test(rest) || (/[（(]/u.test(rest[0]) && groupedFactor(rest, false));
}

// 紧邻的文献和说明可以连续出现。逐项核对，遇到明确端点或误差时，原话只覆盖了读数的一部分。
// 其余说明只调整右侧算式与单位的起点，不能越过括号因子。
function completeReadingEnd(view: ClaimProse, end: number, claim: string) {
  const tail = view.text.slice(end, end + 256).split('\n', 1)[0];
  let rest = tail.trimStart(), seen = false;
  while (rest) {
    const ref = rest.match(referencesAtStart);
    if (ref) rest = rest.slice(ref[0].length);
    else {
      const length = noteLength(rest);
      if (claimSuffix.test(rest) || rangeEnd.test(rest) || readingNote(rest, length, claim)) return null;
      if (!length) break;
      const note = rest.slice(0, length), from = end + tail.length - rest.length;
      if (groupedFactor(note, false, {
        formulaEnd: !!view.insideFormula?.[end - 1], cited: false,
        compact: (inner, offset, name) => compactName(view, from + note.indexOf(inner) + offset, name),
      })) break;
      rest = rest.slice(length);
    }
    seen = true;
    rest = rest.trimStart();
  }
  if (!seen) return end;
  // “30%[1]x”和“30[1]²”仍有因子或上下标。其余运算和单位从说明之后继续核对。
  if (/^[\p{N}⁺⁻₀-₉]/u.test(rest) || (hasComparisonOperator(claim) && variableHead.test(rest))) return null;
  return end + tail.length - rest.length;
}

/** 普通段落中的等式也不能截断。检查运算符相邻的操作数，避免把行文标点当成算式。 */
function partOfCalculation(view: ClaimProse, start: number, end: number, claim: string) {
  const { text, insideFormula } = view;
  // “质量为 30 g + 2 g”和“质量=30 g + 2 g”都不能截成第一个量。
  const right = text.slice(end, end + 48);
  const op = right.match(rightOperation);
  // “/”后面是单位、字母或普通数字时，交给 completeClaim 区分分母与另一条完整读数。
  // 其他分母和乘数共用操作数判断，包括“/√2”“/|a|”和“/ − ⌊x⌋”。
  if (op && !(divisionSlash.test(op[0]) && unitContinuation.test(right.trimStart()))) {
    const term = right.slice(op[0].length).replace(/^[+＋−－-][ \t]*/u, '');
    // 和左项一样，读数后可接任意语言的量名。保留“+ 期末成绩 20 分”“+ ￥20”和带括号的项。
    if (/^[.．]?[\p{N}\p{L}\p{Sc}\p{Ps}\p{Pi}"'\\∞]/u.test(term)
      || factorAfter.test(term) || factorPairs.has(term[0])) return true;
  }
  if (!hasComparisonOperator(claim)) return false;
  const left = text.slice(Math.max(0, start - 48), start);
  if (leftOperation.test(left)) return true;
  // 展平算式会省略运算符两侧的空格。认定紧凑型号前按原处坐标复查连接号。
  const compact = (at: number, name: string) => compactName(view, at, name);
  const adjacentGroup = (side: string, before: boolean, from?: number) => groupedFactor(side, before, {
    numerator: from !== undefined,
    formulaEnd: !!insideFormula?.[end - 1], cited: sourceLead.test(left),
    compact: (inner, offset, name) => {
      const at = before ? (from ?? start - side.length) + side.lastIndexOf(inner) : end + side.indexOf(inner);
      return compact(at + offset, name);
    },
  });
  // “GPT-4 F1=30%”中 4 是型号的编号。只认词界前的完整名称，保留变量、函数、单位和算式。
  const model = () => {
    if (!variableHead.test(claim) && !han.test(claim[0])) return false;
    // 型号旁的年份和版本号可带括号。普通的 (2)、(x+1) 等因子仍参与计算。
    // 名称可带下标。仅在空格边界识别外部页码，不把 [1], pp. 2–3 里的 3 当成系数。
    // 文献到中文指标的空白可能已经折叠，先按名称到文献的边界判断。
    const labelText = left.trimEnd();
    const beforeRefs = labelText.replace(nameReferences, '');
    if (beforeRefs.length < labelText.length && /\p{L}/u.test(beforeRefs)
      && !functionBefore.test(beforeRefs) && !leftOperation.test(beforeRefs) && !leftDivision.test(beforeRefs)) return true;
    // 中文和全角括号旁的空格会折叠。年份或版本括注本身提供词界，仍需核实前面的完整型号。
    const numbered = /^[a-z][\p{N}@_-]/iu.test(claim);
    const dated = releaseNote.test(labelText) && (numbered || (han.test(claim[0]) && namedReading(claim)));
    if (!dated && (!variableHead.test(claim) || !left.endsWith(' '))) return false;
    let lead = labelText;
    for (;;) {
      const shorter = lead.replace(trailingReferences, '').replace(releaseNote, '');
      if (shorter === lead) break;
      lead = shorter;
    }
    if (dated && labelBefore.test(lead + ' ')) return true;
    // “A F1=30%”中，独立的大写组名和带编号的百分比指标分别成词。
    // 式内、明确含运算前文或后接普通变量时仍然按前置因子核对。
    const score = numbered && /^[A-Z]/u.test(claim) && /[%％]$/u.test(claim);
    if ((dated || score) && !insideFormula?.[start + 1]
      && /(?:^|[。！？!?；;，,\n]|[.．] ) *[A-Z](?:\[\p{N}+\])?$/u.test(dated ? lead : labelText)) return true;
    // Llama 3 和 Llama 3.1 的编号都与 F1 分开写。不能把 Let 2、sin 2 等式前言当成型号。
    const version = lead.match(modelVersion);
    if (version) {
      const name = version[1];
      return !englishConnectors.has(name.toLowerCase()) && !englishPreposition.test(version[0])
        && !formulaPredicate.test(name) && !equationIntro.test(name)
        && !functionBefore.test(name) && !namedUnit.test(name);
    }
    const token = lead.match(numberedModel);
    if (!token || functionBefore.test(token[2]) || namedUnit.test(token[2])) return false;
    // XLM-R 一类缩写最后的字母也可能是变量，只在有明确括注时连同名称一起核对。
    if (!/\d$/u.test(token[1]) && !(dated && /[-‐‑_][A-Z]$/u.test(token[1]))) return false;
    // 小写名称还要求后接 F1、P@10 一类明确的指标，不能把 cost-2 x 里的减数当成编号。
    if (!numbered && !dated && !/[A-Z]/u.test(token[2])) return false;
    // 单独的斜线也可能是除法。只有连接号后的规格可写成 ViT-B/16。
    if (token[1].includes('/') && !/[-‐‑]/u.test(token[1])) return false;
    return compact(start - left.length + lead.length - token[1].length, token[1]);
  };
  const label = (labelBefore.test(left) && !functionBefore.test(left)) || model();
  if (!label && factorBefore.test(left) && (variableHead.test(claim) || /^[\p{N}\p{Script=Latin}(（]/u.test(claim))) return true;
  if (operandAtEnd.test(claim) && factorAfter.test(right)) return true;
  if (!label && variableHead.test(claim)) {
    // “2 x”“2α”“xα”与“(a+b)x”均有前置因子。编号括注和普通说明不算乘数。
    if (coefficientBefore.test(left) || functionBefore.test(left) || /[\p{Script=Latin}\p{N}]$/u.test(left)) return true;
  }
  if (!label && (variableHead.test(claim) || han.test(claim[0])) && adjacentGroup(left, true)) return true;
  // 斜线还能分隔两条完整读数，右侧的边界由 completeClaim 核对。
  if (leftDivision.test(left)) {
    // 为前一项的文献与短括注保留空间，不扩大相邻算式的查找范围。
    // 先在可见块内取左项。若当前块只有括号算式，略过括注后也不能借用上一块的数字。
    const block = text.slice(Math.max(0, start - 256), start).split('\n').at(-1)!;
    const numerator = block.trimEnd().slice(0, -1).trimEnd();
    // 先核对紧邻的算式，不能把 2(a+b) 的因子当成说明后再拆开分母。
    if ((/[)）]$/u.test(numerator) && adjacentGroup(numerator, true, start - block.length))
      || /[\p{L}\p{N})）] *[＊*∗×÷⋅] *[+−-]?\p{N}+(?:[.,．]\p{N}+)*$/u.test(numerator)) return true;
    const prior = readingContext(numerator, view, start - block.length).split(readingClauseBreak).at(-1)!.trim();
    const parallel = hasComparisonOperator(prior) || (isNumericClaim(prior) && adjacentReading(claim, view, start));
    if (!parallel || !digit.test(prior)) return true;
    // “原式为 2 / F1=30%”的“为”引出整个算式，不能据此把分母截成独立指标。
    const term = prior.match(/(?:原式|算式|公式|等式|表达式|方程式?)(?:为|是|写作|写成|[：:]) *(.+)$/u);
    if (term && singleOperand.test(term[1])) return true;
  }
  // 叹号后还有运算或明确的阶乘标注才视为算式。普通句末叹号保留。
  if (factorialOperation.test(right)) return true;
  // 引语端点已经过节点内部检查，前一字符在公式内时，右侧括注位于公式之外。
  return adjacentGroup(right, false);
}

/** “原文说得分”和“实验组成功率”可能跨界切成“说得”和“组成”。
 * 只有转述或组名之后的完整指标及其数值关系才跨越词界，不能把“包含”拆出“含”。 */
function reportedMetric(text: string, at: number, claim: string) {
  return /(?:说|写|称|讲|记|(?:观察|注意|考虑|提|查|读|看|测)到|[\p{L}\p{N}] ?[组班队])$/u.test(text.slice(Math.max(0, at - 4), at))
    && /^\p{Ideographic}{2}/u.test(claim)
    && namedReading(claim);
}

/** 原稿、改稿均按完整的词和单位定位。“不超过 30%”里的“超过 30%”不是另一份相同断言。 */
function* claimPositions(view: ClaimProse, claim: string, shape: string, tokens = words.segment(view.text)) {
  const { text, insideFormula } = view;
  for (let at = findStatement(text, claim); at >= 0; at = findStatement(text, claim, at + claim.length)) {
    const end = at + claim.length;
    if (insideFormula?.[at] || insideFormula?.[end]) continue;
    const boundary = completeReadingEnd(view, end, claim);
    if (boundary === null || partOfCalculation(view, at, boundary, claim)
      || claimFormula(view, at, claim.length).shape !== shape) continue;
    // 按同一可见块内的相邻字符核对，强调标记、空白或软换行都可能占用原稿坐标。
    if (metricQualifier.test(text.slice(Math.max(0, at - 24), at)) && namedReading(claim)) continue;
    if (han.test(preceding(text, at)) && han.test(text[at]) && tokens.containing(at)?.index !== at) {
      // “考虑到达标线”“要求是不超过”会跨界切成“到达”“是不”。完整比较仍须核对，
      // 后续修饰词检查会排除“不超过”中的“超过”。单字“含”仍不能从“包含”中截出。
      if (!leadingComparison.test(claim) && !(text[at - 1] === '到' && /^达[标到]/u.test(claim))
        && !reportedMetric(text, at, claim)) continue;
    }
    if (beforeClaim(text, at) || qualifiedReading(text, at, claim)
      || !completeClaim(view, end, claim, tokens, boundary)) continue;
    yield at;
  }
}

// “乙组的温度”和“乙组：温度”的主语相同。只剥离末尾连接语和可选的时间，保留名称内部的字词和编号。
function ownerName(lead: string) {
  const name = lead.trim().replace(/[的：:]$/u, '').trimEnd();
  return withoutTimeSuffix(name).replace(/的$/u, '').trimEnd();
}

const connective = /然而|但是?|而[且是]?|不过/u;

// 同一句可能列出不同的读数，不能要求前一条与引语完全相同。只在完整陈述后取下一项，
// 不拆“第 2、3 组”和 km/h。按相邻分隔符扫描，不能反复核对整段前缀。
const readingListBreak = new RegExp(/[、/／∕⁄，|｜和与及且或]|以及|(?<!\p{N}),|,(?!\p{N})/u.source
  + '|' + connective.source, 'gu');
const followingUnit = new RegExp('^ *([\\p{L}\\p{N}·^⁻]{1,16}) *(?=' + readingListBreak.source + ')', 'u');

function lastReadingLead(lead: string) {
  let start = 0, from = 0;
  for (const { 0: separator, index } of lead.matchAll(readingListBreak)) {
    const part = lead.slice(from, index);
    if (divisionSlash.test(separator)) {
      const unit = lead.slice(index + 1, index + 26).match(followingUnit)?.[1];
      if (unit && (measureNames().has(unit) || (/\p{Script=Latin} *$/u.test(part) && /^\p{Script=Latin}/u.test(unit)))) continue;
    }
    from = index + separator.length;
    if (separator === '，' || separator === ',') continue;
    if (transferRelation.test(part) || isNumericClaim(part)) start = from;
  }
  return lead.slice(start).trimStart();
}

// 冒号、逗号可以引出主语，也可以尾随主语。只分开括号以外的文字，
// 名称中的括号和编号按原样匹配。另起的表号和轮次仍交给原有的前言判断。
const labelFields = /[（(][^()（）\n]{0,94}[）)]|[：:，]|(?<!\p{N}),|,(?!\p{N})/gu;

function labelNote(content: string) {
  // “实测”说明读数的性质。不能据此去掉模型版本、班号或其他名称后缀。
  return timeAside(content) || /^(?:19|20)\d{2}$/u.test(content.trim()) || /^(?:实测(?:值|数据)?|测量值|measured)$/iu.test(content.trim())
    || (/[图表]/u.test(content) && !skipIntro('（' + content + '）'));
}

function nameField(lead: string, claim: string) {
  let from = 0;
  for (const { 0: mark, index } of lead.matchAll(labelFields)) {
    if (mark.length === 1 && index + 1 < lead.length) from = index + 1;
  }
  const field = lead.slice(from).trim().replace(/[，,：:]$/u, '').trimEnd();
  if (!field || isReferenceAside(field) || (from > 0 && timeAside(field))) return '';
  const name = skipIntro(field, claim).replace(/的$/u, '').trimEnd();
  const note = name.match(/[（(]([^()（）\n]{1,94})[）)]$/u);
  return ownerName(note && labelNote(note[1]) ? name.slice(0, note.index) : name);
}

// 同段复述与跨段转移都从原话所在分句取主语，不跨可见块拼接。
function claimSubject(view: ClaimProse, claim: string, from: number, to: number, afterReading = false) {
  const { text, periodBreaks, ends } = view;
  // 先定位名称后的出处，以免把 [1, p. 2] 中的点误当作句号。
  const tailNote = text.slice(Math.max(from, to - 96), to);
  for (const { index } of tailNote.matchAll(/ (?=[\[［])/gu)) {
    const suffix = tailNote.slice(index);
    if (afterNameReferences.test(suffix) && !afterOwner(suffix, claim)) {
      to -= suffix.length;
      break;
    }
  }
  let start = to;
  while (start > from && !/[。！？!?；;\n]/u.test(text[start - 1]) && !periodBreaks?.has(ends[start - 1])) start--;
  // 只在已定位的两个完整读数之间跳过列举标点。保留名称内部的“第 1、2 组”和复合单位。
  let lead = text.slice(start, to).trim();
  if (afterReading) {
    for (let length = noteLength(lead); length; length = noteLength(lead)) lead = lead.slice(length).trimStart();
    lead = lead.replace(/^[\s、/／∕⁄，,]+/u, '');
  }
  lead = lastReadingLead(lead);
  const tail = lead.split(clauseBreak).at(-1)!;
  const owner = nameField(lead, claim) || adjacentOwner(lead, lead.length - tail.length);
  if (!owner) return '';
  // 组名与指标之间可有表号、日期或分隔符。只略过独立说明，保留另有读数的条件。
  const suffix = lead.slice(lead.lastIndexOf(owner) + owner.length);
  return afterOwner(suffix, claim) ? owner + suffix : owner;
}

/** 整句更正表号也可能选中多份相同的原话。逐处保留同一读数、公式结构和紧邻主语，
 * 不能借后文的副本抵消改值或转移对象。分段只扫描相邻命中间的文字。 */
function repeatedClaimChanged(before: string, after: string, claim: string, names: string[], retained: string[]) {
  if (names.length > retained.length) return true;
  const anchors = new Set(names);
  const more = additionalReading(before, after, claim);
  let next = 0;
  for (const owner of retained) {
    // 只更正名称时，原名称已撤掉。若它仍在另一读数前，不能靠同型读数总数相同放行。
    const old = names[next];
    if (owner === old || (!more && names.length === retained.length && old && owner && !after.includes(old))) next++;
    // 新增另一个明确对象的同值读数不改变原话，也不能代替任何一个原对象。
    else if (!owner || anchors.has(owner)) return true;
  }
  if (next !== names.length) return true;
  // 原话逐处保留时，给其他对象补数不改变原话。无从区分主语时仍保守处理。
  if (!more) return false;
  for (const anchor of anchors) {
    if (!anchor) return true;
    if (after.indexOf(anchor) !== after.lastIndexOf(anchor) && additionalReading(before, after, claim, anchor)) return true;
  }
  return false;
}

/** 只在比较句首的原处读数时略过时间与版本前言，保留行政区、组别等实际主语。 */
const timeIntro = /(?:本|这|此|上|下|当|前)(?:一次|一轮|学期|年度|季度|学年|次|轮|期|届|年|月|周|季)|此前|当前|目前|现在|今年|去年/u;
const startsConnective = new RegExp('^\\s*(?:' + connective.source + ')', 'u');
const relativeIntro = new RegExp(connective.source + '|则|' + timeIntro.source + '|[新原旧](?:规定|规则|版本)中?|最新|(?:修订|修正|更正|修复|调整|修改|更新|变更|复核)后', 'u');
const datedIntro = /\p{Nd}{4}(?:年(?:\p{Nd}{1,2}月(?:\p{Nd}{1,2}[日号])?)?|[-/.]\p{Nd}{1,2}[-/.]\p{Nd}{1,2})|[春夏秋冬]季|[上下]半年|第[\p{N}一二三四五六七八九十百零两]+(?:学期|季度|轮|次|届|期)/u;
const readingIntro = new RegExp('^(?:(?:' + relativeIntro.source + '|' + datedIntro.source + ')的?)+', 'u');

const timeMarkers = new RegExp(timeIntro.source + '|' + datedIntro.source, 'gu');
const timePhrase = new RegExp('(?:[在于自按据]|根据|截至)?(?:' + timeMarkers.source + ')+', 'u');
const startsTime = new RegExp('^' + timePhrase.source, 'u');

// “甲班在第 1 轮”和“甲班第 1 轮”都可直接接指标。仅取时间前的对象，不跨越其他陈述。
function timeOwner(lead: string, after: string) {
  const part = lead.slice(-96).split(/而|但是?|不过/u).at(-1)!.trim().replace(readingIntro, '');
  const at = part.search(timePhrase);
  if (at > 0) return part.slice(0, at).trimEnd();
  // 改稿可能新增括注、时间或逗号。后面仍会检查对象在两版中是否唯一。
  const label = ownerName(part.replace(/[，,]$/u, ''));
  if (at === 0 || !label) return '';
  const index = after.indexOf(label);
  if (index < 0) return '';
  const rest = after.slice(index + label.length).trimStart();
  return label !== lead.trim() || /^[，,]/u.test(rest) || noteLength(rest) || startsTime.test(rest) ? label : '';
}

// 单独列出的日期或轮次可以换写。仍有其他读数或谓语时，不能把整个分句当成时间。
function timeAside(text: string) {
  if (!startsTime.test(text)) return false;
  const rest = text.replace(timeMarkers, '');
  return !digit.test(rest) && !predicate.test(rest) && !rest.match(comparisons) && !personAction.test(rest);
}

/** 日期或序次会改变整段前言。只取紧邻指标且在两版都唯一的最长尾部，
 * 不用两班共有的“班的”或英文单词内部的片段作主语。 */
function stableLead(lead: string, before: string, after: string) {
  if (!lead || after.includes(lead)) return lead;
  // 范围仅限原话旁，避免在每个长段落上逐字扫描全文。
  for (let i = Math.max(1, lead.length - 32); i <= lead.length - 2; i++) {
    if (/\p{Script=Latin}/u.test(lead[i - 1]) && /\p{Script=Latin}/u.test(lead[i])) continue;
    const suffix = lead.slice(i);
    if (!/\p{L}/u.test(suffix) || !after.includes(suffix)) continue;
    if (before.indexOf(suffix) !== before.lastIndexOf(suffix) || after.indexOf(suffix) !== after.lastIndexOf(suffix)) break;
    return suffix;
  }
  return lead;
}

// “高一（2）班在第 1 轮中”在括号后仍有名称和轮次。只略过完整的时间后缀。
function withoutTimeSuffix(label: string) {
  const when = label.search(timePhrase);
  return when >= 0 && timeAside(label.slice(when)) ? label.slice(0, when).trimEnd() : label;
}

/** 逗号或括注可能隔开对象与指标。只在两版都能唯一定位时使用这段前文。 */
function* detachedLeads(text: string, at: number, lead: string, after: string) {
  const owner = timeOwner(lead, after);
  if (owner) yield owner;
  let prior = text.slice(Math.max(0, at - 96), at).trimEnd();
  while (/[）)，,]$/u.test(prior)) {
    let start = prior.length - 1, depth = 0;
    for (; start >= 0; start--) {
      const ch = prior[start];
      if (ch === ')' || ch === '）') depth++;
      if (ch === '(' || ch === '（') depth--;
      // “甲班……而乙班（第二轮）……”的前一条读数也不能成为乙班的主语。
      if (depth < 0 || (!depth && start !== prior.length - 1
        && (/[。！？!?\n，,；;而但]/u.test(ch) || prior.slice(start - 1, start + 1) === '不过'))) break;
    }
    const segment = prior.slice(start + 1).trimStart();
    const full = segment.replace(readingIntro, '');
    // “乙班（第 1 轮）3 人缺考（共 40 人）”已含独立读数。不能越过它把乙班借给后面的分句。
    for (const match of full.matchAll(/[）)]([^（()）]*)/gu)) {
      if (digit.test(withoutTimeSuffix(match[1]))) return;
    }
    if (full) yield full;
    const named = timeOwner(full, after);
    if (named) yield named;
    // 年份和轮次可以写在对象的括注里，不能要求两版的时间也相同。
    const label = full.split(/[（(]/u, 1)[0].trimEnd();
    if (label && label !== full) yield label;
    // 两个逗号之间常是复用的前言。不能越过独立读数去借用更早的主语。
    if (start < 0 || !/[，,]/u.test(prior[start]) || (digit.test(full) && !timeAside(segment))) break;
    prior = prior.slice(0, start + 1).trimEnd();
  }
}

const readingStart = new RegExp(comparisons.source + '|' + mathOperators.source + '|' + digit.source, 'iu');

// “图 2-1”“见表 1.2、1.3”“实验组 1、2”里的序号应整体识别。不能吞掉后接单位的独立读数。
const noteIndex = /(?:[图表班组队区线]|编号|来源\[)[-－]?\p{N}+(?:[.．、,至到及和与或~～—–－-]第?\p{N}+)*[a-z]?(?=$|所示|中|的|[，,；;（()）\]、])/giu;
// 编号可以在对象名内部或末尾，匹配时不从原文里删去。
const labelIndex = /\p{N}+(?:、第?\p{N}+)*(?=[）)]?(?:年级|[班组队号区线级站室]))|(?:[\p{Script=Latin}班组队区线]|编号)[-－]?\p{N}+$/gu;

/** 句首读数也可能属于逗号或括注前的对象。仅取紧邻且不含其他读数的名称。 */
function adjacentOwner(text: string, at: number) {
  if (!at || !/[）)，,]/u.test(text[at - 1])) return '';
  // “甲班，本次考试，第一轮，…”可能连续标记时间和出处。只在紧邻范围内回看。
  const from = Math.max(0, at - 96);
  while (at > from) {
    const aside = text.slice(from, at).match(/[，,](?:[（(]([^()（）\n]+)[）)][，,]?|([^，,。！？!?；;\n]+)[，,])$/u);
    if (!aside) break;
    const field = aside[1] ?? aside[2];
    if (!isReferenceAside(field) && !timeAside(field)) break;
    at -= aside[0].length - 1;
  }
  for (const lead of detachedLeads(text, at, '', text)) {
    const part = lead.replace(/[，,]$/u, '').trim();
    const owner = withoutTimeSuffix(part.replace(/[（(][^（()）]*[）)]$/u, '').trimEnd());
    if (!owner) continue;
    // 班级、组别等名称可以带编号。仅在排除独立读数时略过明确的编号，返回完整名称用于比对。
    const rest = owner.replace(labelIndex, '');
    return digit.test(rest) ? '' : owner;
  }
  return '';
}

/** 从开头扣除独立括注和时间说明，留下原文后缀核对精确位置。 */
function skipIntro(text: string, claim?: string) {
  let rest = text.trimStart().replace(/^[，,：:]/u, '').trimStart();
  // 已定位的主体可能增删组号或注释。不能越过另一个独立的数值条件。
  for (;;) {
    const length = noteLength(rest);
    if (length) {
      // 第 1、2 组、实验组 1 和图表引用是编号。分开检查括注里的各个说明，保留真正的读数。
      const note = rest.slice(1, length - 1).trim().replace(timeMarkers, '')
        .replace(/\p{N}+(?:[、至到及和与或~～—–-]第?\p{N}+)*(?=[组班号队页])/gu, '')
        .replace(noteIndex, '')
        .split(clauseBreak).map(part => part.trim().replace(labelIndex, '').replace(/^\p{N}+$/u, '')).join(' ');
      if (digit.test(note) || predicate.test(note) || note.match(comparisons) || hasComparisonOperator(note)) break;
      rest = rest.slice(length).trimStart().replace(/^[，,：:]/u, '').trimStart();
      continue;
    }
    const intro = rest.slice(0, 96).match(/^([^，,；;。！？!?\n()（）]+)[，,]/u);
    if (!intro || !timeAside(intro[1])) break;
    rest = rest.slice(intro[0].length).trimStart();
  }
  rest = rest.replace(/^的[：:]?/u, '').trimStart();
  // 时间说明可直接接在主语与原话之间。原稿已知终点，在改稿中只找紧随说明的同一指标或读数。
  const time = rest.match(startsTime);
  if (time) {
    const local = rest.slice(0, 96).split(/[，,；;。！？!?\n()（）]/u, 1)[0];
    // 比较关系也可能改变。先找原指标，原话直接从比较开始时保留新的比较符或比较词。
    const head = claim && claimMetric(claim);
    const at = claim === undefined ? rest.length : head ? local.indexOf(head, time[0].length)
      : local.slice(time[0].length).search(readingStart) + time[0].length;
    if (at >= time[0].length && at <= local.length && timeAside(local.slice(0, at))) return rest.slice(at);
    rest = rest.slice(time[0].length).replace(/^的/u, '');
  }
  return rest.replace(readingIntro, '').trimStart();
}

/** 同一原块必定整组验收。两处选区合起来才能写成“误差小于 2 ℃”时，也要核对这份合稿。
 * 重叠的建议没有合法合稿，仍按单项记录依赖，交给原有严格校验整块退回。 */
function claimRevisions(items: ClaimEdit[]) {
  const revisions: ClaimEdit[][] = [];
  const complete = new Set<ClaimEdit[]>();
  for (const parts of Map.groupBy(items, item => item.block).values()) {
    if (parts.length > 1) revisions.push(...parts.map(item => [item]));
    parts.sort((a, b) => a.offset - b.offset);
    if (parts.every(({ offset }, i) => !i || offset >= parts[i - 1].offset + parts[i - 1].edit.before.length)) {
      revisions.push(parts);
      complete.add(parts);
    }
  }
  return { revisions, complete };
}

function revisedBlock(parts: ClaimEdit[], body: string, excerpts: VerificationExcerpts) {
  const { block } = parts[0];
  const edits = parts.map(({ edit, offset }) => ({
    start: offset, end: offset + edit.before.length, text: edit.after,
  }));
  return claimProse(excerpts.prose(replaceRanges(body, edits, block.start, block.end)));
}

/** 一个块里可能先引用某条读数，随后再独立复述。按可见位置统计正文里的副本，
 * 避免用段首那一处引语代表整段。跨行和嵌套引语沿用逐字保护的配对规则。 */
function bodyCopies(text: string, positions: number[]) {
  if (!positions.length) return 0;
  let cursor = 0, plain = 0;
  for (const { index, 0: block } of text.matchAll(/[^\n]+/g)) {
    if (cursor === positions.length) break;
    if (positions[cursor] >= index + block.length) continue;
    for (const { start, end } of [...quotedRanges(block)].sort((a, b) => a.start - b.start)) {
      while (cursor < positions.length && positions[cursor] < index + start) {
        cursor++;
        plain++;
      }
      while (cursor < positions.length && positions[cursor] < index + end) cursor++;
    }
  }
  return plain + positions.length - cursor;
}

// 页码与并列文献里的句读不分开读数。记录原文位置，保留名称和编号内部的空白。
const readingBoundary = new RegExp(referenceSequence + '|([。！？!?；;\\n]|[.．](?!\\p{N})|' + readingListBreak.source + ')', 'giu');
function readingParts(text: string) {
  const sections: string[] = [];
  let from = 0;
  for (const match of text.matchAll(readingBoundary)) {
    if (match[1]) {
      const end = match.index + match[0].length;
      sections.push(text.slice(from, end));
      from = end;
    }
  }
  sections.push(text.slice(from));
  return sections;
}

/** 各句的读数不变、原话仍在原位时，只核对名称转移。若原话跨句移位，
 * 仍要检查原处的条件与读数，不能借另一班的同一句话抵消改动。 */
function unchangedReadings(before: string, after: string, positions: number[], matches: number[]) {
  const original = readingParts(before), revised = readingParts(after);
  if (original.length !== revised.length) return false;
  let left = 0, right = 0, at = 0;
  for (const [i, text] of original.entries()) {
    const next = revised[i];
    left += text.length;
    right += next.length;
    let size = 0;
    while (size < text.length && size < next.length && text.at(-1 - size) === next.at(-1 - size)) size++;
    while (at < positions.length && positions[at] < left) {
      if (left - positions[at] > size || left - positions[at] !== right - matches[at]) return false;
      at++;
    }
    if (text === next) continue;
    if (!size || Math.max(text.length, next.length) - size > 96 || !isNumericClaim(text.slice(-size))
      || isNumericClaim(text.slice(0, -size)) || isNumericClaim(next.slice(0, -size))) return false;
  }
  return at === positions.length;
}

// 只取紧邻当前读数的时间。两段日期相同而前面的读数不同，不能把两个日期拼成一个。
function readingPeriod(text: string, at: number) {
  const lead = text.slice(Math.max(0, at - 96), at).split(/[。！？!?；;\n]/u).at(-1)!;
  return lastReadingLead(lead).match(timeMarkers)?.at(-1) ?? '';
}

// 原话保留时，还要沿完整指标寻找同一对象的另一条读数。数值前的说明可能不同，
// 先按名称和原话位置排除其他对象及未改的副本，保留比较、近似和正负号。
function peerReadings(view: ClaimProse, claim: string, metric: string, positions: number[], owners: Set<string>) {
  const { text } = view;
  const kept = new Set(positions), readings = new Set<string>();
  const periods = new Set(positions.map(at => readingPeriod(text, at)));
  for (let at = findStatement(text, metric); at >= 0; at = findStatement(text, metric, at + metric.length)) {
    if (kept.has(at)) continue;
    const rest = text.slice(at + metric.length, at + claim.length + 96).trimStart();
    const value = rest.match(relatedValue)?.[0];
    if (!value) continue;
    // 本月与上月分别有读数时，更正上月不能改动本月的引语。
    const when = readingPeriod(text, at);
    if (when && !periods.has(when)) continue;
    const label = claimSubject(view, claim, Math.max(0, at - 96), at);
    // 斜线也可列举原式中的独立读数。第二项没有复述第一项的主语时不继承它。
    if (!label && !owners.has('') && /[/／∕⁄] *$/u.test(text.slice(Math.max(0, at - 8), at))) continue;
    if (!label || owners.has(label)) readings.add(label + '\n' + value.trimEnd());
  }
  return readings;
}

interface LostReadings { names: Set<string>; whole: boolean }

/** 对齐原分句，完整保留的分句前后可以增删独立说明。
 * 整段投影复用核查原话的排版与数值边界，不能靠公共后缀或原始 Markdown 子串判断。 */
function touchesClaim(
  parts: ClaimEdit[], left: number, right: number, claim: string, shape: string,
  body: string, excerpts: VerificationExcerpts, moved?: LostReadings, inBlockQuote = false,
) {
  const { block } = parts[0];
  if (left < block.start || block.end < right) return true;
  const before = claimProse(excerpts.prose(body.slice(block.start, block.end)));
  const after = revisedBlock(parts, body, excerpts);
  if (before.text === after.text && !before.insideFormula && !after.insideFormula) return false;
  const positions = [...claimPositions(before, claim, shape)];
  const matches = [...claimPositions(after, claim, shape)];
  if (!positions.some(at => block.start + before.starts[at] === left
    && block.start + before.ends[at + claim.length - 1] === right)) return true;
  // 改名可能同时改值。先记录移走的主语，另一段把不同读数转给它时才能识别成组修订。
  if (moved || matches.length) {
    const owners = (view: ClaimProse, offsets: number[]) => offsets.map((at, i) =>
      claimSubject(view, claim, i ? offsets[i - 1] + claim.length : 0, at, i > 0));
    const original = owners(before, positions), retained = owners(after, matches);
    if (moved) {
      const kept = new Set(retained);
      moved.whole = !inBlockQuote && positions.length > matches.length
        && bodyCopies(before.text, positions) > bodyCopies(after.text, matches);
      for (const owner of original) {
        if (/\p{L}/u.test(owner) && !kept.has(owner)) moved.names.add(owner);
      }
    }
    const metric = transferMetric(claim);
    if (metric && original.length === retained.length && original.length <= MAX_RECOVERY_EDITS) {
      const names = new Set(original);
      const values = peerReadings(before, claim, metric, positions, names);
      for (const value of peerReadings(after, claim, metric, matches, names)) if (!values.has(value)) return true;
    }
    // 两版保留的原话数相同。名称互换时按完整新旧名称及指标核对，
    // 不能拿“乙组”命中“新乙组”，也不能把 F1 和 F2 都截成 F。
    if (original.length === retained.length && original.length <= MAX_RECOVERY_EDITS
      && original.every(name => /\p{L}/u.test(name)) && retained.every(name => /\p{L}/u.test(name))) {
      const names = new Set(original);
      for (const name of names) if (gainsReading(before, after, name, claim, shape)) return true;
      // 原句及对应原话逐字留在原处，前后另起的读数已逐个核过完整主语。不能再凭出处或名称子串关联。
      const paragraph = before.text.trimEnd(), offset = matches[0] - positions[0];
      if (offset >= 0 && /[。！？!?；;.．]$/u.test(paragraph) && after.text.startsWith(paragraph, offset)
        && (!offset || /[。！？!?；;.．] *$/u.test(after.text.slice(0, offset)))
        && original.every((name, i) => name === retained[i] && matches[i] === positions[i] + offset)) return false;
      if (names.size === original.length && new Set(retained).size === retained.length
        && unchangedReadings(before.text, after.text, positions, matches)) return false;
    }
    if (matches.length > 1) return repeatedClaimChanged(before.text, after.text, claim, original, retained);
  }
  if (positions.length > matches.length) return true;
  const pos = positions[0], retained = matches[0];
  if (before.text === after.text) return false;
  // 两版的时间、版本前言可能不同。以相同方式找出前言之后仍需对齐的主语。
  const rawLead = clauseLead(before.text, pos);
  const newLead = clauseLead(after.text, retained);
  if (rawLead === undefined || newLead === undefined) return true;
  // 转折词可以直接分开两条读数。“乙班 3 人迟到而 3 人缺考”的后半句没有显式主语。
  const localLead = (s: string) => {
    const part = (digit.test(s) ? s.split(connective).at(-1)! : s).trim();
    return /[中时前后]$/u.test(part) && timeAside(part) ? '' : part.replace(readingIntro, '').trimStart();
  };
  const lead = localLead(rawLead), revised = localLead(newLead);
  const old = stableLead(ownerName(lead), before.text, after.text);
  const metric = claimMetric(claim);
  // “乙班在第 1 轮，A 而 B”中，转折之后的 B 不继承 A 前的班名。
  const priorOwner = (text: string, index: number, before: string) => digit.test(before) && connective.test(before)
    ? '' : adjacentOwner(text, index - before.length);
  const owner = old ? '' : priorOwner(before.text, pos, rawLead);
  const current = old ? '' : revised || priorOwner(after.text, retained, newLead);
  if (owner && current === owner && after.text.indexOf(owner) !== after.text.lastIndexOf(owner)
    && additionalReading(before.text, after.text, claim, owner)) return true;
  // 从完整分句的起点向前找对象，保留括注和逗号。后接的“的”、轮次或时间不属于对象名。
  for (const label of detachedLeads(before.text, pos - rawLead.length, rawLead, after.text)) {
    const original = before.text.indexOf(label), location = after.text.indexOf(label);
    if (location < 0 || original !== before.text.lastIndexOf(label) || location !== after.text.lastIndexOf(label)) continue;
    const prefix = skipIntro(before.text.slice(original + label.length, pos));
    const tail = skipIntro(after.text.slice(location + label.length), claim);
    if (!tail.startsWith(prefix)) continue;
    const part = tail.slice(prefix.length);
    if (after.text.length - part.length === retained) {
      return additionalReading(before.text, after.text, prefix + claim, label);
    }
    // 已唯一定位原主语，原话却被移到另一处。旧位置仍有读数时，不能要求符号、单位或谓语也与原话相同。
    if (metric ? part.startsWith(metric) : part.search(readingStart) === 0) return true;
  }
  // 原话从分句开头开始时，另一对象名下已存在的读数不能抵消原处的改动。
  // 只比直接从该指标或条件开始的读数，保留独立插入的另一对象及其说明。
  if (!old) {
    // 原句没有主语，保留的副本却属于别的对象。原处的新读数可能已换符号、单位或谓语。
    const moved = !metric && !!current && current !== owner;
    const pattern = metric || readingPattern(claim);
    // 逗号和括号可以在原话内部。分句只提供查找起点，不用它截短原话。
    const width = Math.max(1, Array.from(clauses(claim)).length);
    const valueCount = claim.match(numericLiteral)?.length ?? 1;
    // “第 1 组 3 人缺考”需保留班号和动作，仅将动作前的人数视作读数。
    const event = !transferMetric(claim) && metric && current === owner
      ? claim.search(/\p{N}+(?:[.,]\p{N}+)*[十百千万亿兆]*个?[人名位]/u) : -1;
    const period = readingPeriod(before.text, pos);
    const keptPeriod = period && period === readingPeriod(after.text, retained);
    const readings = (text: string, index: number) => {
      const markers = new Set<string>();
      const parts = Array.from(clauses(text));
      const end = index + claim.length;
      const read = (from: number, until?: number) => {
        const named = adjacentOwner(text, from);
        if (named && named !== owner && (current === owner || named === current)) return;
        const segment = text.slice(from, until);
        const part = skipIntro(segment.replace(startsConnective, ''), claim);
        // 跳过“本轮，”后可能正好回到原话内部。不能把原话的第一项当成另一条独立读数。
        const at = from + segment.length - part.length;
        if (at >= index && at < end) return;
        if (keptPeriod) {
          const when = readingPeriod(text, at);
          if (when && when !== period) return;
        }
        const key = metric ? part : readingPattern(part);
        const start = moved ? key.search(/[\uFFFB\uFFFC]/u) : key.indexOf(pattern);
        // 只允许紧挨条件的修饰语。带另一对象的副本不能掩盖句首新增的否定。
        if (start === 0 || (start > 0 && beforeClaim(key, start) === key.slice(0, start).trimEnd())) {
          // 第 1 组、F1 和 Recall@10 中的数字属于名称，整段指标必须对上。
          if (metric && !digit.test(part.slice(start + metric.length))) return;
          if (event > 0 && (!part.startsWith(claim.slice(0, event), start)
            || !transferPattern(part.slice(start + event)).startsWith(transferPattern(claim.slice(event))))) return;
          const other = metric && transferMetric(part.slice(start));
          if (other && other !== metric && beforeClaim(other, other.length) !== other.slice(metric.length).trim()) return;
          // 另一班的“4 人”不能抵消“30 人中，4 人”这一整段的改动。
          let count = 0, last = 0;
          for (const value of part.matchAll(numericLiteral)) {
            last = value.index + value[0].length;
            if (++count === valueCount) break;
          }
          if (last) markers.add(part.slice(0, last));
        }
      };
      for (const [i, { start: from, end: to }] of parts.entries()) {
        // 原话与新值可直接用转折词相连。仅在完整原话结束的位置补一个起点，保留后面的主语。
        if (from < end && end < to && startsConnective.test(text.slice(end, to))) {
          read(end, parts[i + width]?.start);
        }
        if (from >= index && from < end) continue;
        if (from < index && !localLead(text.slice(from, index))) continue;
        read(from, parts[i + width]?.start);
      }
      return markers;
    };
    const original = readings(before.text, pos);
    return [...readings(after.text, retained)].some(value => !original.has(value));
  }
  // 原前文仍与原话相连时，忽略其他分句的插入、删除及独立人数等变化。
  const anchor = revised.lastIndexOf(old);
  if (anchor >= 0 && !digit.test(revised.slice(anchor + old.length))) {
    return additionalReading(before.text, after.text, claim, old);
  }
  return otherReadings(after.text, retained, claim.length, old.trim(), metric)
    > otherReadings(before.text, pos, claim.length, old.trim(), metric)
    || additionalReading(before.text, after.text, claim);
}

function hasConditionWord(text: string) {
  for (const word of words.segment(text)) {
    if (word.isWordLike && conditionWord.test(word.segment)) return true;
  }
  return false;
}

const personAction = /缺[考席勤]|迟到|早退|请假|到场|报名|参[赛会]|免试|出席|完成|投票|交卷|落选|当选|提交|登记|符合|到岗|担任|出任|成为|[答填写选读记][错对]|作答|答题|交表|选择|选了|签字|弃权|受伤|退出|退[赛场学]|离[开校场]|放弃|拒绝|超时|申请(?!人)|更改|反对|犯错|患病|康复|转学|[调转]岗/u;

// “被调查者”是身份，“选手是学生”“学生被选为代表”另有谓语。
const rolePredicate = /\p{Ideographic}(?:[是为被]|成为|当选|担任|出任)(?=[\p{L}\p{N}])/u;
const roleWord = /者|选手|员|员工|职工|个人|学生|考生|同学|嘉宾|代表|老师|教师|工程师|工人|新生|候选人|教练|教授|导师|讲师|班主任|经理|助教|家[长属]|专家/u;
const roleName = new RegExp('(?:' + roleWord.source + '|\\p{Ideographic}生)$', 'u');

const groupPrefix = /全[体部校班组队院]|所有|其他|每位|各位/u;
// “被选为指导教师”与“参赛学生的指导教师”中，同一职务与动作的位置不同。
const serviceRole = /(?:指导|辅导|带队|任课|联络|协调|管理|服务|监督|组织|带领|培训|负责)(?:教师|老师|导师|员|人员|者|人)$|(?:教练|教授|班主任|经理|助教|专家)$/u;
const roleActions = new RegExp(personAction.source + '|' + outcome.source + '|[是为被]', 'gu');

/** “被选为代表的学生”是身份，“同学已获选代表”有实际主语和动作。
 * 括注可以承接外部主语。量词前后的编号与称谓都不能单独证明发生了事件。 */
function namesRole(text: string, inNote = false) {
  if (!roleName.test(text)) return false;
  const modifier = text.lastIndexOf('的');
  const qualifier = modifier > 0 ? text.slice(0, modifier) : '';
  const noun = text.slice(modifier + 1);
  // “被同学选为代表的学生”中的同学只参与定语。动作之后的主语和谓语仍要核对。
  const agent = qualifier.match(/^(?:已经?|曾经?|均|都|刚|共同)*[被由经].*?(?=为)/u)?.[0].length ?? 0;
  // “全体学生的代表”是职务的完整宾语，不能把其中的“学生”当成前一个职务。
  // 只查动作的宾语。“被全班成员评为优秀个人”里的全班成员是施事。
  const object = qualifier.slice(Math.max(agent, qualifier.lastIndexOf('的') + 1));
  // “当选代表的学生”“被录取为学员的代表”中，前一职务本身是定语的宾语。
  const candidates = /(?:参[赛会训]|出席|各班|报名|候补|参选|入选|受邀|获奖)(?:代表|委员)$/u.test(object);
  const roleTitle = !candidates && (/(?:代表|个人|委员)$/u.test(object)
    || serviceRole.test(object) || /录取为|担任志愿者$/u.test(qualifier));
  // “参赛学生的老师”不必另写“全体”。“全班代表的学生”里的“全班”只修饰职务。
  const people = !roleTitle && roleName.test(object);
  const group = /[组班级队校院系届轮们]$|大家$/u.test(object)
    || (people && (serviceRole.test(noun) || /(?:师|员|志愿者|员工|职工)$/u.test(noun)))
    || (noun.endsWith('代表') && (groupPrefix.test(object) || people));
  for (const action of text.matchAll(roleActions)) {
    if (action.index < agent) continue;
    const lead = text.slice(Math.max(text.lastIndexOf('的', action.index) + 1, agent), action.index);
    // 先检查动作之前有没有明确的人物，不要求主语紧贴动词。
    if (roleWord.test(lead) || /\p{N}个?人/u.test(lead)) return false;
    if (action.index < modifier) {
      // 括注可省略已知主语。“是班级的代表”在作判断，“被选为代表的学生”用完整身份作定语。
      // 职务没有固定的词表。“被选为班长的学生”中，整个动作都在修饰末尾的称谓。
      if (inNote && (action[0] === '是' || (group && /^(?:为|担任|当选|获选|出任|成为)$/u.test(action[0])))) return false;
      continue;
    }
    if (/(?:均|都|全部|共同)/u.test(lead)) return false;
    if (inNote && /^(?:担任|出任|成为|当选|获选|入选)$/u.test(action[0]) && !text.endsWith('选者')) return false;
  }
  return !rolePredicate.test(noun) && !(inNote && /^[是为]/u.test(noun));
}

/** 人数括注和测量定语后都可能另有结果或比较。 */
function hasResultOrComparison(text: string) {
  return personAction.test(text) || outcome.test(text) || predicate.test(text) || hasConditionWord(text)
    || text.search(comparisons) >= 0 || changeInValue.test(text) || hasComparisonOperator(text);
}

/** 在拆并列人数前先找完整括注，允许嵌套。分开核对注内的陈述和注外的谓语，
 * 不能用轮次、日期或组别列表中的数字切断“3 人……缺考”。 */
function countStatement(text: string) {
  let depth = 0, begin = 0, cursor = 0, out = '';
  for (const { index, 0: ch } of text.matchAll(/[（()）]/gu)) {
    if (ch === '（' || ch === '(') {
      if (!depth) begin = index;
      depth++;
    } else if (depth) {
      depth--;
      if (depth) continue;
      const label = text.slice(begin + 1, index).replace(/[（()）\s]/gu, '');
      // “缺考，第 1 组”不能因为以“组”结尾而删掉整段。单独的组名仍按编号看待。
      // 数字之间的顿号可以是角色定语中列举的组号，如“入选第 1、2 组的学生”。
      for (const part of label.split(/[，,；;]|(?<!\p{N})、|、(?!\p{N})/u)) {
        if (/[组班号]$/u.test(part) && !/[人名位<>=≤≥]/u.test(part)
          && ((!personAction.test(part) && !outcome.test(part)) || /^(?:参赛|获奖|报名|入选|合格)组$/u.test(part))) continue;
        if (roleName.test(part)) {
          if (namesRole(part, true)) continue;
          return { hasEvent: true, text };
        }
        if (hasResultOrComparison(part)) return { hasEvent: true, text };
      }
      out += text.slice(cursor, begin);
      cursor = index + 1;
    }
  }
  return { hasEvent: false, text: out + text.slice(cursor) };
}

/** 并列人数先按每个量词短语区分身份与动作，不能只查整段最后两个字。 */
function headcountsOnly(claim: string) {
  // 只有后续数字也领起人数才拆开。组号、轮次和年份都可位于身份定语内。
  const parts = claim.split(/\s*(?:以及|[，,；;至到与及或和、~～—–-])\s*(?=\p{N}+个?[人名位])/u);
  return parts.every(part => {
    if (/^\p{N}+个?人$/u.test(part)) return true;
    const role = part.match(/^\p{N}+[名位]([\p{Ideographic}\p{N}\p{Script=Latin}、]+)$/u)?.[1];
    if (!role || (digit.test(role) && !role.includes('的'))) return false;
    if (roleName.test(role)) return namesRole(role);
    if (rolePredicate.test(role)) return false;
    // “参赛同学”的参赛修饰后面的身份，“同学参赛”则有独立谓语。
    const subject = role.replace(/^(?:尚未|未能|没有|未曾|未|没|不|已经?|曾经?|刚刚?)+/u, '');
    const qualifier = subject.match(personAction) ?? subject.match(outcome) ?? subject.match(/^参[与加]/u);
    if (qualifier?.index !== 0) return false;
    const rest = subject.slice(qualifier[0].length);
    return !!rest && !personAction.test(rest) && !outcome.test(rest) && !predicate.test(rest) && !hasConditionWord(rest);
  });
}

/** 按读数逐项检查，区间里重复的计量单位与名词本身不能证明有断言。 */
function quantityStatement(claim: string) {
  if (outcome.test(claim)) return true;
  const numbers = claim.matchAll(numericLiteral);
  let current = numbers.next();
  while (!current.done) {
    const { index, 0: value } = current.value;
    current = numbers.next();
    const part = claim.slice(index + value.length, current.done ? claim.length : current.value.index).trim();
    if (!current.done && /[比较换抵折兑得需]/u.test(part)) return true;
    // 人、名、位都要跨过轮次、年份和时长核对动作。没有动作时，“人”还要区分速率和工时。
    if (/^(?:[名位]|个?人(?!民币|一组))/u.test(part)) {
      const phrase = claim.slice(index + value.length).split(/(?<!\p{N})\p{N}+个?[人名位]/u, 1)[0];
      if (personAction.test(phrase) || rolePredicate.test(phrase.slice(1))) return true;
      if (/^[名位]/u.test(part)) continue;
    }
    // “3 人参赛”可能被分成“3 / 人参 / 赛”。独立的人时、密度和速率按全单位核对。
    const rest = part.match(/^个?人(?!民币|一组)(\p{Ideographic}{2,})/u)?.[1];
    if (!rest) continue;
    const unit = rest.replace(/^每个?/u, '').replace(/(?:以及|[至到与及和或])$/u, '');
    if (!unit || measureNames().has('人' + unit) || /^(?:(?:毫|微|纳)?秒钟?|千瓦时)$/u.test(unit) || measureWord.test(unit)
      || namedMeasure.test(unit) || measureNames().has(unit.replace(/^(?:平方|立方)/u, ''))) continue;
    return true;
  }
  return false;
}

function hasComparisonOperator(text: string) {
  for (const { 0: op, index } of text.matchAll(mathOperators)) {
    if (op === '∼' && rangeTilde(op, text.slice(Math.max(0, index - 4), index), text.slice(index + 1, index + 6))) continue;
    if (comparisonOperator(op)) return true;
  }
  return false;
}

// 单值和区间共用主语与读数。保留近似词、货币符号及千位分隔符，查找原话时仍逐字比对。
const readingSubject = /[\p{L}\p{N})）\]】] */u.source;
const approximation = /(?:大?约为?|大概|[接将]?近|几乎|恰好|正好|[≈～~])/u.source;
const statedValue = ' *(?:' + approximation + ' *)?(?:\\p{Sc} *)?' + readingValue;
const measuredValue = new RegExp(readingSubject + '(?:(?:[保维]持|稳定)在|为)(?=' + statedValue + ')', 'u');
// “占总数的 30%”要有前置主语。分母的“的”留在谓语中，读数后的“的样本”再按普通定语判断。
const denominatorPart = /(?:[\p{L}\p{N}\p{Sc} 、（）()–—-]|(?<=\p{N})[.,．，](?=\p{N}))/u.source;
const statedProportion = new RegExp(readingSubject + '(?:占' + denominatorPart + '{0,48}?|[仅只才][有为]?)(?='
  + statedValue + '[%％﹪٪‰‱])', 'u');
// 裸区间不构成断言。“在……之间”要求两个完整端点，不越过分句寻找另一个数。
const statedRange = new RegExp(readingSubject + '(?:在|介于)' + statedValue + '[^，,。！？!?；;\\n]{0,32}[至到与和～~∼—–−－-]'
  + statedValue + '[\\p{N}\\p{L}.%％℃℉°/ ]{0,20}之间', 'u');

function isNumericClaim(claim: string) {
  if (!digit.test(claim)) return false;
  if (numericStatement(claim)) return true;
  // 计量动词和读数之间也可以有出处或说明。只补查句型，保留原话里的括注和文献。
  if (!/[（(［\[]/u.test(claim)) return false;
  const context = readingContext(claim);
  return context !== claim && digit.test(context) && numericStatement(context);
}

// 概率、作答结果和分差中的百分数不是人数。保留后面的定语供句中关系判断。
const shareSign = /[%％﹪٪‰‱]/u.source;
const chanceAction = new RegExp('(?:以|按照?)' + statedValue + '(?:' + shareSign + '|' + divisionSlash.source + readingValue
  + ')? *的?(?:[概几机]率|比例)(?!分布|密度|论)(?= *\\p{L})', 'u');
const scoredAction = /(?:[答选猜做判填读写记算][错对]|(?:回答|判断|预测|分类)正确|正确(?:回答|预测|分类)|解出|命中)/u;
const tokenAction = /(?:替换|遮蔽|掩盖|掩码|屏蔽|保留|保持|维持|丢弃|抽取|采样|选中|选择|预测|分类)/u;
const resultAction = new RegExp('(?:' + scoredAction.source + '|' + tokenAction.source + ')'
  + '[了过]?(?:全部|其中)?' + statedValue + '(?:' + shareSign + ' *的?)?', 'u');
// 比较对象可省略。只接受明确的分差，不能把“领先优势 3 分”或“标准差 3”当作判断。
const opponent = /(?:于?[\p{L} .-]{0,16}(?:[班组队版]|对手|模型|基线)|版本[\p{Script=Latin}.-]+|于?[\p{Script=Latin}.-]+(?:\p{N}+(?:\.\p{N}+)*(?: +|(?=约|近)))?|于\p{L}{1,16})/u;
const scoreGap = new RegExp('(?:(?:领先|落后|次于)了?(?:' + opponent.source + ')?|损失了?|[只仅还仍尚]差|差了|(?:两|与|和|比)\\p{L}{1,12}(?<![误偏方分时温价]|标准)差)'
  + statedValue + '(?:个?(?:百分)?点|分|' + shareSign + ')', 'u');
// 比例后的主语可以含有多层定语。“被选中的词元保持不变”有谓语，“被选中的词元”只是名称。
const tokenNoun = /(?:词元|词语|词|输入|标签|样本|文本|句子|标记|字符|字|位置|符号|向量|序列|片段|问题|题目|题|选项|答案|tokens?)/iu;
const tokenObject = new RegExp(tokenNoun.source + '$', 'iu');
const tokenLocation = new RegExp(tokenNoun.source + '[中里内上下]?$', 'iu');
const tokenResult = /(?:[不未][变动]|(?:保持|维持|保留)原[样状值]|原封不动|原样(?:保留|呈现|输出|返回|放回)|不(?:[作做加予被]|进行|发生)(?:任何)?(?:修改|改动|变动|改变|变化|替换|处理))$/u;
// 只用属性名确定宾语的边界。是否构成陈述仍要核对动作和对象。
const tokenProperty = /(?:值|[顺排次词语]序|排列|顺位|位置|编号|序号|索引|形式|形态|形状|样子|状态|大小写|表示|写法|拼写|结构|编码(?:方式)?|样式|格式|标点|字形|原[样状貌文义形]|内容|长度|边界|词[形根性义]|语义|含义|权重|上下文|面貌|嵌入|特征|数量|标识符|本身|信息|对应关系|ID)$/iu;
const originModifier = /的?(?:各自|最初|原[来本有始先]?|现有|当前|初始|先前)$/u;
const tokenModifier = new RegExp('^(?:已经?|未|都|仍|均)?(?:被|(?:随机|直接|重新|全部)?' + tokenAction.source + ')', 'u');
const sharePrefix = new RegExp('^' + statedValue + shareSign + ' *的?', 'u');
const passiveAction = '(?:被[^的被，。；\\s]{0,8}?' + tokenAction.source + '|(?:保持|维持)(?:原值)?不变|原样保留)';
const affectedShare = new RegExp('(?:[将把对]' + statedValue + shareSign + ' *的?\\p{L}{1,32}' + tokenAction.source
  + '|(?<!\\p{N})' + readingValue + shareSign + ' *的?[\\p{L}\\p{N}]{1,32}(?<!的)' + passiveAction + ')', 'u');

// 先找动作，再看后面有没有修饰宾语的成分。区别“输出选中的单词”和“选中的单词”。
const objectAction = new RegExp(tokenAction.source + '|' + scoredAction.source
  + '|选[到取用出]|输出|生成|返回|替代|取代|[使改沿]用|读取|复制|改变|还原|恢复|保存|(?:留|放|写)[入回在]|[改换][成为]|出现在', 'u');
// “快约 60%”和“等待时间缩短 71%”描述相对变化。“最快 10%”只指分位。
const changedShare = new RegExp('(?:(?<!最)[快慢]|缩短|延长)(?:了|至|到|为)?' + statedValue + shareSign, 'u');
// 分项说明经常省去句首的“以”。只有明确引出动作时才识别，保留“10% 的概率分布”等名称。
const listedChance = new RegExp('^' + statedValue + shareSign + ' *的?(?:[概几机]率|比例)'
  + '(?= *(?:原样|直接|随机|重新|被|[会将把用不])*(?:(?:' + objectAction.source
  + ')(?![器机法]|模型|系统)|' + tokenResult.source + '))', 'u');
const tokenSubjectAction = new RegExp(tokenNoun.source + '[中里内上下]?(?:仍然?|一直|未|没[有]?|会|将|均|都|又|再|直接|随机|重新|应该?|可以?)*'
  + '(?:被|' + objectAction.source + ')|(?:' + roleWord.source + ')' + scoredAction.source, 'iu');

function hasObjectAfter(remaining: string) {
  return !/^掉?[过着]?了?$/u.test(remaining.trim());
}

// 先识别词元的属性，再看前面是否有独立动作。“保留词元的原值”有谓语，
// “选中的词元的原值”只指属性。“保留原值的含义”说明的是整个动作。
function isObjectProperty(modifier: string, noun: string) {
  if (!tokenProperty.test(noun)) return false;
  if (noun !== '含义') return true;
  const at = modifier.lastIndexOf('的');
  return !tokenResult.test(modifier) && !/原[样貌状值形]$/u.test(modifier)
    && (at < 0 || !tokenProperty.test(modifier.slice(at + 1)));
}

function namesTokenProperty(text: string) {
  const head = tokenModifier.exec(text);
  if (!head || roleWord.test(text)) return false;
  if (!tokenProperty.test(text) && !tokenLocation.test(text)) return false;
  if (!head[0].endsWith('被') && !text.slice(head[0].length).startsWith('的')) return false;
  return text.includes('的') && !tokenSubjectAction.test(text);
}

function modifiedObject(reading: string, modifier: string, noun: string) {
  const probability = reading.endsWith('率') || reading.endsWith('比例');
  const prefix = probability && /^(?:[也还再只先会能仅]|可以?|有时|随机|直接)*(?:[使改]?用|将|把|从|对|在|向|给)/u.exec(modifier);
  if (prefix) {
    // “用词表中的词元替换原词”在定语后才出现动作。
    if (noun.search(objectAction) > 0) return true;
    // “用选中的词元替换的原词”在动作前已有对象。“使用之前输出的词元”里“之前”不是对象。
    const last = modifier.slice(Math.max(prefix[0].length, modifier.lastIndexOf('的') + 1));
    const verb = objectAction.exec(last);
    if (verb && tokenObject.test(last.slice(0, verb.index).replace(/(?:随机|直接|来) *$/u, '').trimEnd())) {
      modifier = last;
    } else if (prefix[0].endsWith('用') && tokenObject.test(noun)) {
      return hasObjectAfter(modifier.slice(prefix[0].length));
    }
  }
  if (isObjectProperty(modifier, noun)) {
    const owner = modifier.replace(originModifier, '').trimEnd();
    const verb = objectAction.exec(owner);
    const active = probability && verb && !owner.slice(0, verb.index).includes('被');
    if (tokenLocation.test(owner) && (resultAction.test(reading) || active)) return true;
    if (probability && tokenSubjectAction.test(modifier)) return true;
  }
  if (!tokenLocation.test(noun) && !(tokenNoun.test(noun) && tokenProperty.test(noun))) return false;
  if (resultAction.test(reading) || /^[成为在到回]/u.test(modifier)) return true;
  if (!probability) return false;
  const action = objectAction.exec(modifier);
  if (!action || modifier.slice(0, action.index).includes('被')) return false;
  const rest = modifier.slice(action.index + action[0].length);
  if (rest.startsWith('的')) return false;
  if (/^[在到成为回]/u.test(rest) && (tokenLocation.test(rest) || /原[样状值]$/u.test(rest))) return false;
  if (/[入回在]$/u.test(action[0]) && /位置[中上]?$/u.test(rest)) return false;
  return hasObjectAfter(rest);
}

// 先看比例后有没有对象自己的动作，再判断最外层的“的”是否只引出一个名称。
// “被保留在原位置的词元”没有谓语，“词元被保留在原来的位置”中“被”才引出谓语。
function tokenShareStatement(claim: string) {
  const share = sharePrefix.exec(claim);
  if (!share || readingClauseBreak.test(claim)) return;
  const words = claim.slice(share[0].length);
  if (!tokenNoun.test(words)) return;
  // “目的”的末字不分隔定语与宾语。
  if (words.endsWith('的目的') || namesTokenProperty(words)) return false;
  if (tokenResult.test(words)) return true;
  const at = words.lastIndexOf('的');
  const noun = words.slice(at + 1);
  const action = tokenSubjectAction.exec(words);
  if (action) {
    const end = action.index + action[0].length;
    if (at < end) return true;
    if (!hasObjectAfter(words.slice(end, at))) return false;
    const modifier = words.slice(0, at);
    if (tokenLocation.test(noun) || isObjectProperty(modifier, noun)) return true;
    if (tokenLocation.test(modifier) || tokenProperty.test(modifier)) return false;
  }
  if (at > 0 && tokenResult.test(words.slice(0, at))) return false;
  if (tokenLocation.test(noun) && tokenModifier.test(words) && !roleWord.test(words)) return false;
}

function numericStatement(claim: string) {
  const statement = tokenShareStatement(claim);
  if (statement !== undefined) return statement;
  const relation = measuredValue.exec(claim) ?? statedProportion.exec(claim) ?? statedRange.exec(claim);
  const reading = relation ?? resultAction.exec(claim) ?? chanceAction.exec(claim)
    ?? listedChance.exec(claim) ?? changedShare.exec(claim) ?? scoreGap.exec(claim) ?? affectedShare.exec(claim);
  if (reading) {
    // “温度保持在 30 ℃（± 2 ℃）的样本”只有定语和名词。排除后置说明，保留样本自身的动作。
    const tail = withoutShortNotes(claim.slice(reading.index + reading[0].length));
    const at = tail.lastIndexOf('的');
    if (!relation && !readingClauseBreak.test(tail)) {
      if (tokenNoun.test(tail)) {
        if (tail.endsWith('的目的') || (!resultAction.test(reading[0]) && namesTokenProperty(tail))) return false;
        if (tokenResult.test(tail)) return true;
      }
      // “答对 30% 的题目”中“的”领起宾语。“答对 30% 的考生”仍是称谓。
      const afterScore = reading[0].endsWith('的') && scoredAction.test(reading[0]);
      if (afterScore && (namesRole(tail) || tail === '模型')) return false;
      if (afterScore || at >= 0) {
        const noun = tail.slice(at + 1);
        if (/^(?:第?\p{N}|[a-zA-Z])[\p{L}\p{N} .-]*(?:组|班|队|模型|样本|词元)$/u.test(noun)) return false;
        if (at > 0 && modifiedObject(reading[0], tail.slice(0, at), noun)) return true;
        if (/^tokens?$/iu.test(noun)) return false;
      }
    }
    if (at < 0 || tail.search(clauseBreak) >= 0 || /[。！？!?\n]/u.test(tail)) return true;
    const subject = tail.slice(at + 1);
    // “为 3 的倍数”“为 30 元的两倍”仍是数量关系，不能把运算当成被描述的样本。
    if (/^(?:[倍因约]数|[平立]方根?|[零〇一二两三四五六七八九十百千万亿几半分之]+倍?)$/u.test(subject)) return true;
    // “样本达到规定的标准”的比较已有主语，“未达到标准的样本”只是在修饰样本。
    const first = tail.indexOf('的');
    if (first < at && tail.slice(first + 1, at).search(comparisons) > 0) return true;
    if (namesRole(subject)) return false;
    // “达标率仅 30% 的 A 组”仍是定语。组号和样本数本身不能证明后面另有结论。
    const noun = subject.replace(/^[\p{Script=Latin}\p{N}]+ *(?=(?:个)?[组班队类台名份项])/u, '');
    return !/^\p{Ideographic}+$/u.test(noun) || hasResultOrComparison(subject);
  }
  // “个”既可表示人数，也可引出工作日、月份或其他数量。先按原量词检查项目的结果，
  // 再让一般量词和“名”共用主语、括注、定语与动作的判断，保留“个人”及时间单位。
  if (resultStatement.test(claim)) return true;
  claim = claim.replace(/(\p{N}[十百千万亿兆]*)个(?!人|月|小时|工作日|学[期年])(?=\p{Ideographic})/gu, '$1名');
  // 只在判断句型时把人数量词前的小数、千分位和数量级视作同一个数。原话与位置仍逐字核对。
  claim = claim.replace(/(?<!\p{N})(\p{N}+)(?:[.,]\p{N}+)*[十百千万亿兆]*(?=个?[人名位])/gu, '$1');
  // “30% 的学生缺考”与“30 名学生缺考”共用人数句型。仅用于识别谓语，实际核对保留百分号。
  claim = claim.replace(/(?<![\p{N}.,])(\p{N}+)(?:[.,]\p{N}+)*[%％‰‱]的?(?=\p{Ideographic})/gu, '$1名');
  const hasCount = /\p{N}个?[人名位]/u.test(claim);
  if (hasCount) {
    const reading = countStatement(claim);
    if (reading.hasEvent) return true;
    claim = reading.text;
    // 主语可以在人数前面。若后半段只有人数和身份，只检查前文对读数的限定。
    const count = claim.match(/(?<!\p{N})\p{N}+(?=个?[人名位])/u);
    if (count?.index !== undefined && headcountsOnly(claim.slice(count.index))) {
      if (!count.index) return false;
      claim = claim.slice(0, count.index + count[0].length);
    }
  }
  // “含有 3 亿参数的模型”只有定语和名词，不能与另一处同样配置的对象互相约束。
  if (/^[只仅]?(?:含有?|包含|具有|拥有|需要?|有)(?:大?约|近)?\p{N}[\p{L}\p{N} .,%％]{0,32}的\p{Ideographic}+$/u.test(claim)
    && !outcome.test(claim) && !personAction.test(claim)) return false;
  if (predicate.test(claim) || changeInValue.test(claim) || claim.match(comparisons)
    || reportedCount.test(claim) || measurementVerb.test(claim) || hasEnglishQuantity(claim)) return true;
  if ((hasCount || startsDigit.test(claim)) && quantityStatement(claim)) return true;
  return hasComparisonOperator(claim) || hasConditionWord(claim);
}

// 只从实际数值关系处截出指标，不能把 Recall@10 和 Recall@5 中的数字当成测量值。
const transferRelation = new RegExp('(?:[大小高低多少]于或?等于|' + metricVerb + '|' + comparisonSign.source + '+|在|介于|'
  + approximation + ' *[是为]?)(?=' + statedValue + ')', 'iu');

const relatedValue = new RegExp('^' + transferRelation.source + statedValue, 'iu');
const readingApproximation = new RegExp(approximation + ' *(?=' + numberStart + ')', 'gu');

// “超过约 35%”“约 4 人缺考”未写出指标名，仍需核对比较位置、单位和完整动作。
function transferPattern(text: string) {
  return readingPattern(text.replace(readingApproximation, '')).replace(/ *([\uFFFB\uFFFC]) */gu, '$1');
}

// 引语可能连对象名一起引用。先按括号外的连接语、时间或来源拆分，保留名称内的标点。
// 没有连接语时只列举指标前的词界，由另一段的实际名称和完整指标共同确定切分。
function namedReadings(claim: string) {
  const readings = new Map<string, string>();
  const at = claim.search(transferRelation);
  const head = claim.slice(0, at < 0 ? 96 : Math.min(at, 96)).trimEnd();
  const splits: number[] = [];
  const tokens = words.segment(head);
  for (let i = 1; i < head.length; i++) {
    const rest = claim.slice(i);
    const length = noteLength(rest);
    if (length && !labelNote(rest.slice(1, length - 1))) {
      i += length - 1;
      continue;
    }
    // 主语在引号内外时沿用同一文献边界。先取完 [1, p. 2]，不能在内部逗号处拆分。
    if (length || afterNameReferences.test(rest) || /^[的：:，,]/u.test(rest) || startsTime.test(rest)) {
      const statement = afterOwner(rest);
      if (statement.length < rest.length && isNumericClaim(statement)) {
        readings.set(head.slice(0, i).trimEnd(), statement);
        return readings;
      }
    }
    const token = tokens.containing(i);
    // 词法分割有时会把 BERT-base 分成 BERT- 和 base，不能拿半个名称拼成另一条指标。
    if (token?.index === i && token.isWordLike && !/[-‐‑_.@/]/u.test(head[i - 1])) splits.push(i);
  }
  for (const i of splits) {
    const statement = claim.slice(i);
    if (isNumericClaim(statement)) readings.set(head.slice(0, i).trimEnd(), statement);
  }
  return readings;
}

function transferMetric(text: string) {
  const at = text.search(transferRelation);
  return at > 0 ? text.slice(0, at).trimEnd() : '';
}

/** 同段换名和跨段换名用同一条件。只计原对象的同一指标新出现的不同读数。 */
function gainsReading(before: ClaimProse, after: ClaimProse, owner: string, statement: string, shape: string) {
  if (!owner || !after.text.includes(owner)) return false;
  const count = (view: ClaimProse) => {
    const metric = transferMetric(statement), pattern = metric ? '' : transferPattern(statement);
    if (!view.text.includes(owner)) return 0;
    const kept = new Set(claimPositions(view, statement, shape));
    let total = 0;
    for (const { from, start, reading } of ownerReadings(view.text, owner, statement)) {
      // 仍为同一完整数值的副本不算改值。“得分=300”不能靠相同开头抵消“得分=30”。
      if (kept.has(start)) continue;
      if (metric ? transferMetric(reading) !== metric : !transferPattern(reading).startsWith(pattern)) continue;
      if (claimSubject(view, statement, from, start) === owner) total++;
    }
    return total;
  };
  return count(after) > count(before);
}

type QuotedClaim = { claim: string; shape: string; end: number; view: ClaimProse };

/** 只检查各块的完整合稿。另一段给原主语新分配了不同的同指标读数时，
 * 两段和原引语才共同验收。相同读数、独立改名、近似名称和别的指标保持独立。 */
function linkTransfers(
  moved: Map<ClaimEdit[], LostReadings>, complete: Set<ClaimEdit[]>, quoted: QuotedClaim, key: string,
  body: string, excerpts: VerificationExcerpts,
) {
  // 和候选引语共用恢复上限，不为超大替换逐个主语扫描全文。
  const losses = [...moved.values()];
  if (losses.reduce((n, row) => n + row.names.size + Number(row.whole), 0) > MAX_RECOVERY_EDITS) return false;
  // 只有正文失去整条原话时，才需检查名称被引号包含的情形。候选切分不计作多个不同的主语。
  const { claim, shape, end, view } = quoted;
  // statement 是去掉名称和连接语的原话后缀。按后缀起点重取公式位置，保留上下标、分式等结构差异。
  const embedded = losses.some(row => row.whole) ? Array.from(namedReadings(claim), ([name, statement]) => ({
    name, statement, suffixShape: shape && claimFormula(view, end - statement.length, statement.length).shape,
  })) : [];
  for (const target of complete) {
    const { block } = target[0];
    const after = revisedBlock(target, body, excerpts);
    const before = claimProse(excerpts.prose(body.slice(block.start, block.end)));
    for (const [source, { names, whole }] of moved) {
      if (source === target) continue;
      if ([...names].some(name => gainsReading(before, after, name, claim, shape))
        || (whole && embedded.some(({ name, statement, suffixShape }) =>
          gainsReading(before, after, name, statement, suffixShape)))) {
        source[0].claims.add(key);
        target[0].claims.add(key);
      }
    }
  }
  return true;
}

/** 只在局部恢复时，找出多条建议同时改动的数值引语及其正文复述。沿用可见文字与原稿坐标，
 * 不用单个读数、单位或相同材料把独立事实合组。 */
function collectSharedClaims(
  body: string,
  view: ClaimProse, blockQuotes: EditRange[],
  candidates: ClaimEdit[], excerpts: VerificationExcerpts,
) {
  const items = candidates.filter(({ edit, offset }) =>
    replacementText(body, offset, edit.before, edit.after) !== edit.before);
  const { text, starts, ends } = view;
  // 按同一个可见范围筛选引语和修订。即使只选中相邻英文单词，也可跨过字间空白和排版，
  // 但不能越过块边界或其他可见内容。提交给严格校验的摘录、坐标不变。
  const changesIn = (from: number, to: number) => {
    while (from && /[ \t*_~]/u.test(text[from - 1])) from--;
    while (to < text.length && /[ \t*_~]/u.test(text[to])) to++;
    // 可见块间的换行没有原文宽度。不能借它把前一块的末尾或后一块的开头算作相邻用词。
    const left = text[from - 1] === '\n' ? starts[from] : ends[from - 1] ?? 0;
    const right = text[to] === '\n' ? ends[to - 1] : starts[to] ?? body.length;
    return items.filter(({ edit, offset }) => offset <= right && offset + edit.before.length >= left);
  };
  const claims = new Map<string, QuotedClaim>();
  const remember = (quoted: string, at: number) => {
    let n = quoted.trimEnd().replace(/[。！？.!?；;，,：:、…]+$/u, '').trimEnd().length;
    while (n < quoted.length && view.insideFormula?.[at + n]) n++;
    const claim = quoted.slice(0, n).trimStart();
    if (digit.test(claim)) {
      const { shape, comparison } = claimFormula(view, at + n - claim.length, claim.length);
      if (comparison || isNumericClaim(claim)) {
        claims.set(JSON.stringify([claim, shape]), { claim, shape, end: at + n, view });
      }
    }
    // 与独立恢复的预算一致，超大替换不做无界的逐句全文扫描。
    return claims.size <= MAX_RECOVERY_EDITS;
  };
  for (const { 0: block, index } of text.matchAll(/[^\n]+/g)) {
    if (!changesIn(index, index + block.length).length) continue;
    // 与严格入口共用普通 Markdown 引用的实际范围。学习辅助容器不因此变成逐字引语。
    if (blockQuotes.some(q => q.start <= starts[index] && ends[index + block.length - 1] <= q.end)) {
      let from = 0;
      const refs = block.matchAll(inlineReferences);
      let ref = refs.next();
      for (const { segment, index: offset } of sentences.segment(block)) {
        const to = offset + segment.length;
        // 分句不能截断 [1, p. 2] 或括号外的 [1], pp. 2–3，完整出处仍在逐字原话内。
        while (!ref.done && ref.value.index + ref.value[0].length <= to) ref = refs.next();
        if (!ref.done && ref.value.index < to) continue;
        // ICU 可能把 .NET 的首点或 R2.甲 的前缀单独切出。和主语定位一样，核实原文的空格。
        const prefix = segment.trimEnd();
        if (/^[\p{Script=Latin}\p{N}_.．-]*[.．]$/u.test(prefix) && /^\p{L}/u.test(block.slice(to, to + 2))
          && !view.periodBreaks?.has(ends[index + offset + prefix.length - 1])) continue;
        if (changesIn(index + from, index + to).length && !remember(block.slice(from, to), index + from)) return false;
        from = to;
      }
    }
    for (const { start, end } of quotedRanges(block)) {
      if (changesIn(index + start, index + end).length && !remember(block.slice(start + 1, end - 1), index + start + 1)) return false;
    }
  }
  if (!claims.size) return true;
  const { revisions, complete } = claimRevisions(items);
  const tokens = words.segment(text);
  for (const [key, entry] of claims) {
    const { claim, shape } = entry;
    const checked = new Set<ClaimEdit[]>();
    const moved = new Map<ClaimEdit[], LostReadings>();
    for (const i of claimPositions(view, claim, shape, tokens)) {
      const changes = changesIn(i, i + claim.length);
      const left = starts[i], right = ends[i + claim.length - 1];
      for (const parts of revisions) {
        // 同一原块按实际改稿核对一次。只选中表号也可能同时追加同组的另一读数。
        const item = parts[0], { block } = item;
        const combined = complete.size > 1 && complete.has(parts);
        if (checked.has(parts) || (!combined && item.claims.has(key))) continue;
        if (left < block.start || right > block.end) {
          if (parts.some(part => changes.includes(part))) item.claims.add(key);
          continue;
        }
        const lost = combined ? { names: new Set<string>(), whole: false } : undefined;
        // 题内提议更正引语本身不代表正文中发生了组名转移。
        const quoted = blockQuotes.some(q => q.start <= block.start && block.end <= q.end);
        if (touchesClaim(parts, left, right, claim, shape, body, excerpts, lost, quoted)) item.claims.add(key);
        if (lost && (lost.names.size || lost.whole)) moved.set(parts, lost);
        checked.add(parts);
      }
    }
    if (moved.size && !linkTransfers(moved, complete, entry, key, body, excerpts)) return false;
  }
  return true;
}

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
  const view = excerpts.prose(body, original.tree);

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
    located.push({ edit, block, finalBlock, queries, reads, offset: start, claims: new Set<string>() });
  }
  if (!collectSharedClaims(body, claimProse(view), original.blockQuotes, located, excerpts)) return [];

  // 后出现的计算前提可能同时关联两组，合并所有直接或间接依赖，不依赖候选顺序。
  let groups: (typeof located)[] = [];
  for (const item of located) {
    const connected = groups.filter(group => group.some(other =>
      item.block === other.block || item.finalBlock === other.finalBlock
      || item.queries.some(query => other.queries.includes(query))
      || !item.claims.isDisjointFrom(other.claims)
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
