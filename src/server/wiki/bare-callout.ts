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
 */
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { Node as MdastNode, Parent as MdastParent, Root as MdastRoot } from 'mdast';
import { ANSWER_LABEL_RE } from './quiz-separator';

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
}

export interface BareCalloutRepair {
  content: string;
  repaired: BareCalloutViolation[];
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
 * **不下钻 blockquote**：已经在引用块里的 `[!type]` 是合规形态，正是我们要保留的。
 * 围栏代码块天然不是 paragraph，故「代码块里讲 callout 语法」不会被误判。
 */
function bareBlocks(markdown: string): BareBlock[] {
  const found: BareBlock[] = [];

  const walk = (node: MdastNode): void => {
    if (!isParent(node)) return;
    if (node.type === 'blockquote') return; // 合规形态，整棵跳过
    const children = node.children;
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      if (child.type === 'paragraph') {
        const head = plainText(child).split('\n')[0];
        const m = CALLOUT_RE.exec(head);
        const startLine = child.position?.start.line;
        if (m && startLine !== undefined) {
          const { endIndex, endLine } = extend(children, index, m[1].toLowerCase());
          found.push({
            line: startLine,
            type: m[1].toLowerCase(),
            head,
            index,
            endIndex,
            startLine,
            endLine,
          });
          index = endIndex; // 已吸收的兄弟节点不再单独扫描
          continue;
        }
      }
      walk(child);
    }
  };

  walk(parse(markdown));
  return found;
}

/**
 * 按 C3 的保守边界向后吸收兄弟节点。
 *
 * 只吸收**结构上必然属于 callout** 的块：
 * - 围栏代码块 / `$$` 块——`[!diagram]` 的图本体留在外面必然是坏的；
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
      end = i;
      continue;
    }
    // 裸 quiz 连 `---` 都没写时，答案是一个带「答案：」标签的普通段落。不吸收它，
    // 答案就留在正文里继续剧透，而且对两道护栏都「干净」：quiz 护栏只检查引用块**内部**，
    // 看不见外面的答案。吸收之后，排在本护栏之后的 quiz 护栏就能发现「有答案没分隔符」
    // 并补上 `---`——两道护栏由此组合成一条完整链路（C2 的顺序依据）。
    if (type === 'quiz' && node.type === 'paragraph' && ANSWER_LABEL_RE.test(plainText(node))) {
      end = i;
      continue;
    }
    break;
  }

  return { endIndex: end, endLine: lineOf(end) };
}

/** 判定裸 callout，按文档顺序返回。 */
export function findBareCalloutViolations(markdown: string): BareCalloutViolation[] {
  return bareBlocks(markdown).map(({ line, type, head }) => ({ line, type, head }));
}

/**
 * 把裸 callout 逐行加上 `> ` 前缀。
 *
 * 覆盖范围内的**空行必须变成 `>`**，否则引用块会在第一个空行终止，`[!diagram]` 的 mermaid
 * 就被切到 callout 外面去了。合规内容逐字节不变（C4）。
 */
export function repairBareCallouts(markdown: string): BareCalloutRepair {
  const blocks = bareBlocks(markdown);
  if (blocks.length === 0) return { content: markdown, repaired: [] };

  const lines = markdown.split('\n');
  for (const block of blocks) {
    for (let n = block.startLine; n <= block.endLine; n += 1) {
      const line = lines[n - 1];
      if (line === undefined) continue;
      lines[n - 1] = line.trim() === '' ? '>' : `> ${line}`;
    }
  }

  return {
    content: lines.join('\n'),
    repaired: blocks.map(({ line, type, head }) => ({ line, type, head })),
  };
}
