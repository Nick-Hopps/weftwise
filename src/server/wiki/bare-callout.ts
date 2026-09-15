/**
 * 裸 callout（缺少 `> ` 引用标记的 `[!type]` 块）的确定性判定与修复。
 *
 * 渲染侧判据是纯结构的：`markdown-client.ts::visitCallouts` **只给 blockquote 打
 * `data-callout` 标记**。enricher 偶尔整页脱模、把 callout 写成裸段落，于是 `[!pitfall]`
 * 一类标记直接以字面文本混在散文里；更糟的是 `createRemarkQuiz` 复用那个标记，拿不到就不
 * 切分——**quiz 答案不折叠、直接剧透，也没有判分按钮、该页永远产不出掌握度证据**。
 * 实测 `vector-spaces.md` 16 个 callout 全裸（同一个 ingest job 写的 `matrix.md` 则 21/21 合规）。
 *
 * 本模块是**摄入侧**的兜底，渲染侧刻意不放宽（放宽会把正文里谈论 callout 语法的句子
 * 变成 callout）。与 `quiz-separator.ts` 同构，并且**必须排在它前面**跑：裸形态下
 * `quizBlocks()` 只遍历 blockquote，什么都发现不了，quiz 护栏对这一页是瞎的。
 * 设计稿见 `docs/specs/2026-09-15-bare-callout-guard.md`。
 *
 * 判定与渲染必须用**同一套解析**，否则护栏与渲染各说各话——故这里镜像
 * `markdown-client.ts` 的 remark 插件集（parse + frontmatter + gfm + math）。
 *
 * **已知盲区**（判据是「段落**首行行首**的 `[!type]`」，下面几种都检测不到，不要误以为全覆盖）：
 * - **marker 紧贴上一段、中间没有空行**：CommonMark 下它是上一段的第二行，`head` 取到的是
 *   上一段首行。这里不做处理——归属本就有歧义，自动修复要猜「这一段从哪里开始」。
 * - **blockquote 内部非首位的 `[!type]`**：见下面 `bareBlocks` 的注释。
 * - **列表项内的裸 callout**：判定得到，但 `repairable: false`，只报告不修复（C6）。
 */
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { Node as MdastNode, Parent as MdastParent, Root as MdastRoot } from 'mdast';
import { ANSWER_LABEL_RE, BREAK_LINE_RE } from './quiz-separator';

/**
 * 镜像 `markdown-client.ts::CALLOUT_RE`。刻意**不**另立「四种合法类型」白名单：
 * 精确语义是「这行若在引用块里，渲染侧就会把它变成 callout」，而渲染侧对 type 名不设限。
 * 另立名单只会与渲染侧漂移，让模型自造的 type 名悄悄逃过护栏。
 */
const CALLOUT_RE = /^\[!([\w-]+)\]/;

export interface BareCalloutViolation {
  /** marker 所在行（1-based） */
  line: number;
  /** callout 类型（小写），如 `quiz` / `diagram` */
  type: string;
  /** marker 行文本，便于人读 */
  head: string;
  /**
   * 能否确定性修复。**列表项内的裸 callout 为 false**：逐行加 `> ` 这个手法在列表上下文里
   * 结构上就是错的——`- [!pitfall] …` 会变成 `> - [!pitfall] …`，把列表劈成两段，
   * 且产出的 blockquote 首子节点是 list 而非 paragraph，渲染侧 `tagCalloutBlockquote`
   * 因此**拿不到 `data-callout`**（实测修复前后 callout 数都是 0）。修了等于结构破坏 +
   * 依然不渲染 + 判定器从此报「干净」，比不修更差。故只报告、不改写，交人工。
   */
  repairable: boolean;
}

export interface BareCalloutRepair {
  content: string;
  /** 已确定性包进引用块的 */
  repaired: BareCalloutViolation[];
  /** 判定为违规但**拒绝修复**的（列表项内），仍以字面文本渲染，需人工处理 */
  skipped: BareCalloutViolation[];
}

function isParent(node: MdastNode): node is MdastParent {
  return Array.isArray((node as MdastParent).children);
}

function plainText(node: MdastNode): string {
  if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') {
    return (node as unknown as { value: string }).value;
  }
  if (isParent(node)) return node.children.map(plainText).join('');
  return '';
}

function parse(markdown: string): MdastRoot {
  return unified()
    .use(remarkParse)
    .use(remarkFrontmatter, ['yaml'])
    .use(remarkGfm)
    .use(remarkMath)
    .parse(markdown) as MdastRoot;
}

interface BareBlock extends BareCalloutViolation {
  /** marker 段落在 parent.children 中的下标 */
  index: number;
  /** 该 callout 应当覆盖的最后一个兄弟节点下标（含），按 C3 的保守边界 */
  endIndex: number;
  /** 覆盖范围的起止行（1-based，含） */
  startLine: number;
  endLine: number;
}

/**
 * 收集顶层（及任意嵌套 parent 下）的裸 callout 段落。
 *
 * **不下钻 blockquote**：blockquote 内部的裸 callout **不在本轮范围**——注意这不等于
 * 「里面的都合规」：渲染侧只认 blockquote 的**首个**子段落（`markdown-client.ts::tagCalloutBlockquote`），
 * 所以 `> 某人说：` / `>` / `> [!quiz] 自测` 这种形态里的 `[!quiz]` 同样是字面文本、答案照样剧透，
 * 而本函数对它返回 `[]`。跳过整棵子树是刻意的取舍（在引用块内部再判「第几个子节点」会把
 * 判据复杂度推高一个量级），但别把它读成「已经合规」。
 *
 * 围栏代码块天然不是 paragraph，故「代码块里讲 callout 语法」不会被误判。
 */
function bareBlocks(markdown: string): BareBlock[] {
  const found: BareBlock[] = [];
  const sourceLines = markdown.split('\n');

  const walk = (node: MdastNode, inList: boolean): void => {
    if (!isParent(node)) return;
    if (node.type === 'blockquote') return; // 合规形态，整棵跳过
    const nowInList = inList || node.type === 'list' || node.type === 'listItem';
    const children = node.children;
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      if (child.type === 'paragraph') {
        const head = plainText(child).split('\n')[0];
        const m = CALLOUT_RE.exec(head);
        const startLine = child.position?.start.line;
        if (m && startLine !== undefined) {
          const { endIndex, endLine } = extend(children, index, m[1].toLowerCase(), sourceLines);
          found.push({
            line: startLine,
            type: m[1].toLowerCase(),
            head,
            index,
            endIndex,
            startLine,
            endLine,
            repairable: !nowInList,
          });
          index = endIndex; // 已吸收的兄弟节点不再单独扫描
          continue;
        }
      }
      walk(child, nowInList);
    }
  };

  walk(parse(markdown), false);
  return found;
}

/**
 * 按 C3 的保守边界向后吸收兄弟节点。
 *
 * 只吸收**结构上必然属于 callout** 的块：
 * - 其后**连续**的围栏代码块 / `$$` 块，数量不限、且对所有 callout 类型一视同仁
 *   （不只 `[!diagram]`）——图本体留在 callout 外面必然是坏的，而「连续几个」没有歧义；
 * - `[!quiz]` 的 `---` 加其后恰好一个段落——canonical 模板就是 问题 / `---` / 答案。
 *
 * **刻意不吸收尾随的普通段落**：`[!diagram]` 后面那一段可能是图注（该进去），也可能是
 * 正文论述（该留下），两者结构完全相同、只有语义不同（实测 `vector-spaces.md` 三处各有各的
 * 归属）。停在这里的产物是一个形状正确的 callout，只是图注留在了正文——可读、不丢内容，
 * 比猜错边界强。
 */
function extend(
  children: readonly MdastNode[],
  index: number,
  type: string,
  sourceLines: readonly string[],
): { endIndex: number; endLine: number } {
  let end = index;
  const lineOf = (i: number) => children[i].position?.end.line ?? 0;

  for (let i = index + 1; i < children.length; i += 1) {
    const node = children[i];
    if (node.type === 'code' || node.type === 'math') {
      end = i;
      continue;
    }
    if (type === 'quiz' && node.type === 'thematicBreak') {
      const answer = children[i + 1];
      if (answer && answer.type === 'paragraph') {
        end = i + 1;
        i += 1;
        continue;
      }
      // `---` 后面没有答案段落：仍然吸收这条孤零零的分隔符。留在外面它会变成文档级 `<hr>`
      // 把小节切碎；包进去只是一个带空答案区的 quiz，可读且不丢内容。刻意为之。
      end = i;
      continue;
    }
    // 裸 quiz 连 `---` 都没写时，答案是一个带「答案：」标签的普通段落。不吸收它，
    // 答案就留在正文里继续剧透，而且对两道护栏都「干净」：quiz 护栏只检查引用块**内部**，
    // 看不见外面的答案。吸收之后，排在本护栏之后的 quiz 护栏就能发现「有答案没分隔符」
    // 并补上 `---`——两道护栏由此组合成一条完整链路（C2 的顺序依据）。
    // 已知取舍：这里只用了 `ANSWER_LABEL_RE`，没有搬 `quiz-separator.ts` 的 `UNAMBIGUOUS_LABELS`
    // 消歧（`答` / `A` 也可能是选择题的选项）。于是裸 quiz 后跟一个 `A: …` 开头的独立段落会被
    // 当答案吸收。存量概率极低（前一版 spec 实测 308 个 quiz 里 307 个只有一个标签行），
    // 且误吸的后果是「选项被折进答案区」而非丢内容，故记录不处理。
    if (type === 'quiz' && node.type === 'paragraph' && ANSWER_LABEL_RE.test(plainText(node))) {
      end = i;
      continue;
    }
    // `---` 前若没有空行，CommonMark 把它吃成 setext 标题（题面成了 `<h2>`）。不认它，
    // 修复就只包住 marker 那一段、产出一个**空 callout**，题面降级成标题、答案继续剧透，
    // 而两个判定器此后都报「干净」。按**原文行形状**认出它，连同答案一起包进去，
    // 后面的 quiz 护栏就能走既有的 `setext-separator` 分支补空 `>` 行。
    if (type === 'quiz' && node.type === 'heading' && isEatenSeparator(node, sourceLines)) {
      const answer = children[i + 1];
      end = answer && answer.type === 'paragraph' ? i + 1 : i;
      if (answer && answer.type === 'paragraph') i += 1;
      continue;
    }
    break;
  }

  return { endIndex: end, endLine: lineOf(end) };
}


/**
 * 这个 heading 其实是被 CommonMark 吃掉的 `---` 分隔符吗？
 *
 * 判据看**原文那一行的形状**（复用 `quiz-separator.ts::BREAK_LINE_RE`，同一条判据只存在一份），
 * 而不是 heading 的文本——setext 标题的文本是它上面那一段，`---` 本身在 mdast 里已经不见了。
 */
function isEatenSeparator(node: MdastNode, sourceLines: readonly string[]): boolean {
  const end = node.position?.end.line;
  if (end === undefined) return false;
  const line = sourceLines[end - 1];
  return line !== undefined && BREAK_LINE_RE.test(line);
}

/** 判定裸 callout，按文档顺序返回。 */
export function findBareCalloutViolations(markdown: string): BareCalloutViolation[] {
  return bareBlocks(markdown).map(({ line, type, head, repairable }) => ({ line, type, head, repairable }));
}

/**
 * 把裸 callout 逐行加上 `> ` 前缀。
 *
 * 覆盖范围内的**空行必须变成 `>`**，否则引用块会在第一个空行终止，`[!diagram]` 的 mermaid
 * 就被切到 callout 外面去了。合规内容逐字节不变（C4）。
 */
export function repairBareCallouts(markdown: string): BareCalloutRepair {
  const blocks = bareBlocks(markdown);
  const strip = ({ line, type, head, repairable }: BareBlock): BareCalloutViolation =>
    ({ line, type, head, repairable });
  const fixable = blocks.filter((b) => b.repairable);
  const skipped = blocks.filter((b) => !b.repairable).map(strip);
  if (fixable.length === 0) return { content: markdown, repaired: [], skipped };

  const lines = markdown.split('\n');
  for (const block of fixable) {
    for (let n = block.startLine; n <= block.endLine; n += 1) {
      const line = lines[n - 1];
      if (line === undefined) continue;
      lines[n - 1] = line.trim() === '' ? '>' : `> ${line}`;
    }
  }

  return { content: lines.join('\n'), repaired: fixable.map(strip), skipped };
}
