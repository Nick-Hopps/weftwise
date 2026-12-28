import katex from 'katex';
import type { Root, RootContent } from 'mdast';
import { createArticleParser } from './article-toc';
import { MARKDOWN_FRONTMATTER_START } from './ingest-input';
import { scanMathDelimiters, scanMathWithOffsets, type MathDelimiterStats, type CodeRange, type DisplayFence } from './math-delimiter-scan';

export { describeMathStats, type MathDelimiterStats } from './math-delimiter-scan';

const markdown = createArticleParser(true, { frontmatter: false });

/** KaTeX 用 LF 结束注释。只转换交给它的副本，原稿和位置仍以原行界为准。 */
export function texForRendering(tex: string) {
  return tex.replace(/\r\n?/g, '\n');
}

/** 只有阅读器确认闭合、内部又出现双美元的公式才需消歧。
 * 保留能直接渲染的原式，不能因后面还有孤立的标记而拆开正文或注释。 */
function rendersAsWritten(value: string) {
  try {
    katex.renderToString(texForRendering(value), { displayMode: true, output: 'mathml', throwOnError: true, strict: 'ignore', trust: false });
    return true;
  } catch {
    return false;
  }
}

/** 用阅读器确认代码范围和单独的美元公式标记。正文内容保留源码形式，不能用语法树中已反转义的字符串写回。 */
function markdownRegions(source: string, from: number) {
  const hasMath = source.includes('$');
  const possibleList = source.includes('\\[') && source.includes('\\]') && /(?:[-+*]|\d[.)])[ \t]/.test(source);
  if (!hasMath && !possibleList && !/[\x60\t]|~{3}| {4}|<(?:[a-z]|!--)/i.test(source)) return { from, code: [] };
  const display = new Map<number, DisplayFence>();
  const listMarkers = new Set<number>();
  let confirmed: Map<number, number> | undefined;
  function parse(text: string, originalOffset?: (at: number) => number) {
    const body = text.slice(from);
    const blocks: CodeRange[] = [];
    let previous: DisplayFence | undefined;
    function visit(node: Root | RootContent) {
      if (node.type === 'listItem' && node.position?.start.offset !== undefined) {
        const start = from + node.position.start.offset;
        listMarkers.add(originalOffset ? originalOffset(start) : start);
      }
      // 原文中的百分号后可能紧接闭栏。只在后面还剩一个孤立的公式标记时，
      // 才允许前一个公式优先使用注释中的候选。空行在合法公式内也能出现。
      if (node.type === 'math') {
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start === undefined || end === undefined) return;
        const raw = body.slice(start, end);
        // 未闭合时，过度缩进的标记仍在 value 内。核对行数，防止把它当成闭栏。
        const rows = node.value ? node.value.split(/\r\n?|\n/).length : 0;
        const marker = /[\r\n][ \t>]*(\${2,})[ \t]*$/.exec(raw)?.[1];
        const closed = marker && node.position!.end.line - node.position!.start.line > rows;
        if (raw.trim() === '$$' && previous) previous.beforeLone = true;
        // 阅读器允许闭栏宽于开栏。没有同行内容、无需判断内部紧贴的双美元时，
        // 整块按阅读器的实际范围保留，不让多出的 $ 变成行内公式或后文。
        const close = closed ? from + start + raw.lastIndexOf(marker) : -1;
        if (originalOffset) {
          if (close >= 0 && !node.meta) confirmed!.set(originalOffset(from + start), originalOffset(close));
          return;
        }
        const preserve = !!closed && !node.meta
          && (raw.startsWith('$$$') || marker.length > 2 || !node.value.includes('$$') || rendersAsWritten(node.value));
        const width = raw.match(/^\$+/)![0].length;
        const fence = { to: from + end, close, width, preserve };
        display.set(from + start, fence);
        previous = closed ? fence : undefined;
      } else if (node.type === 'inlineCode' || node.type === 'code' || node.type === 'html'
        || (node.type === 'inlineMath' && text === source)) {
        // 原稿已能排版的行内公式直接保留。初稿新出现的行内公式仍须从原稿转换。
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start === undefined || end === undefined) return;
        const kind = node.type !== 'code' ? 'inline'
          : /^(?:\x60{3}|~{3})/.test(body.slice(start, start + 3)) ? 'fenced' : 'indented';
        blocks.push({ start: from + start, end: from + end, kind });
      } else if ('children' in node) node.children.forEach(visit);
    }
    visit(markdown.parse(body));
    return blocks;
  }
  const blocks = parse(source);
  // 闭栏紧跟公式内容时，remark-math 会把后续示例也包进公式。
  // 只在可能有块公式且初稿有改动时复查一次。两次都在原稿上保护代码，最终写回仍只执行一次。
  if (source.includes('$$') || source.includes('\\[')) {
    const draft = scanMathWithOffsets(source, { from, code: blocks, display, listMarkers });
    if (draft.text !== source) {
      confirmed = new Map();
      for (const block of parse(draft.text, draft.start)) {
        blocks.push({ start: draft.start(block.start), end: draft.end(block.end), kind: block.kind });
      }
      blocks.sort((a, b) => a.start - b.start);
    }
  }
  return { from, code: blocks, display, listMarkers, confirmed };
}

/** 同一对独立围栏使用相同容器时，无需构建语法树。不同缩进仍可能合法，由阅读器判断。 */
function alignedFences(source: string) {
  let prefix: string | undefined;
  let aligned = true;
  let bodyStart = 0;
  // JS 的多行锚点还接受 U+2028、U+2029，Markdown 只认 CR 和 LF。
  const rest = source.replace(/(?<![^\r\n])([ \t>]*)\$\$[ \t]*(?=[\r\n]|$)/g, (line, current: string, at: number) => {
    if (prefix === undefined) {
      prefix = current;
      bodyStart = at + line.length;
    } else {
      // 引用中无前缀的空行也能终止容器，首尾的行尾符本身不计。
      if (prefix !== current) aligned = false;
      else if (current && source.slice(bodyStart, at).split(/\r\n?|\n/).slice(1, -1).some(s => !s.startsWith(current))) aligned = false;
      prefix = undefined;
    }
    return '';
  });
  return aligned && !rest.includes('$$');
}

function regions(source: string, frontmatter: boolean) {
  // 没有未转义的原生开栏，且所有 $$ 都在独立行并对齐时无需改动。避免定稿反复经过语法树。
  if (!/(?:^|[^\\])(?:\\\\)*\\[[(]/.test(source)
      && (!source.includes('$$') || alignedFences(source))) {
    return { from: source.length, code: [] };
  }
  let from = source[0] === '\uFEFF' ? 1 : 0;
  const header = frontmatter && MARKDOWN_FRONTMATTER_START.exec(source);
  if (header) {
    const close = /[\r\n]---[ \t]*(?=[\r\n#]|$)/g;
    close.lastIndex = header[0].length - 1;
    if (close.test(source)) from = close.lastIndex;
  }
  return markdownRegions(source, from);
}

/**
 * 把 LaTeX 原生定界符 `\[…\]` / `\(…\)` 归一成 remark-math 唯一认得的 `$$…$$` / `$…$`。
 *
 * - 为什么在源码字符串层做：Markdown 会把 `\[` 当转义解析成 `[`，到 mdast 阶段反斜杠已丢失。
 * - 为什么单趟扫描而非正则替换：替换产生的 `$$…$$` 不得再被行内扫描二次改写
 *   （`\[ a \(b\) c \]` 否则会变成 `$$ a $b$ c $$` 触发 KaTeX 报错）；同时避免正则回溯的
 *   二次方开销。
 * - 保护区原样拷贝：围栏 / 行内代码、已有 `$…$` / `$$…$$`、`\\` 转义对
 *   （`\\[1em]` 是换行加间距）。
 *
 *   **保护已有公式区不是保守，是必需**：`\text{第 \(m\) 行}` 里的 `\(` 是数学模式下
 *   返回内联数学的合法写法，KaTeX 对它与 `\text{第 $m$ 行}` 产出完全相同的 MathML/HTML
 *   （2026-09-15 实测）。为了「消灭残留 `\(`」而放宽保护区，只会把本来渲染正确的公式改坏。
 * - `\[…\]` 独占成行才输出块级 `$$` 段；嵌在行内输出行内 `$$…$$`，否则会撕裂列表 / 引用 /
 *   表格 / 标题的容器块。
 * - 未闭合的定界符：其后内容原样保留（流式半截内容不能被撕坏）。
 * - 跨行 `$$` 块的围栏必须独占一行（形态 A 重铺）：remark-math 把开栏 `$$` 同行的文字当 meta
 *   丢弃、闭合 `$$` 不独占行则块开到文末。`$$\begin{aligned}…\end{aligned}$$` 因此被重铺成
 *   `$$` ⏎ 内容 ⏎ `$$`，容器前缀按 `layoutDisplay` 逐行剥/铺；单行 `$$…$$` 与行首带正文的
 *   跨行 `$$…$$` 是合法行内公式，不动。见 `docs/specs/2026-09-16-math-fence-reflow-and-lint.md`。
 *
 * **不得**与 `selectionBlocks` 同用——它改变字符串长度，会让透传到 DOM 的块级 offset 与
 * 服务端切片的原始正文错位；`renderMarkdown` 已按此约束门控。阅读页正文因此**不靠渲染端
 * 兜底**，由落库侧保证 vault 内不存在这类定界符，见
 * `docs/specs/2026-09-15-math-delimiter-write-side-normalization.md`。
 */
export function normalizeMathDelimiters(source: string): string {
  return normalizeMathDelimitersWithStats(source).text;
}

/**
 * `normalizeMathDelimiters` 的带计数版本 —— 同一趟扫描，报告改了多少处。
 *
 * 之所以是同一个扫描器而不是另写一个探测函数：任何「哪些 `\(` 该算数」的第二份实现
 * 都会与归一逻辑漂移（尤其是保护区那几条），于是报告和实际改动对不上。
 */
export function normalizeMathDelimitersWithStats(source: string): MathDelimiterStats {
  return scanMathDelimiters(source, regions(source, true));
}

/** 核查需要阅读端的公式结构，也需要把可见文字定位回原稿。只在发生替换时生成映射。 */
export function normalizeMathWithOffsets(source: string, { frontmatter = true } = {}) {
  return scanMathWithOffsets(source, regions(source, frontmatter));
}
