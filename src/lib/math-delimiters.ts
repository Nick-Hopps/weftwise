/**
 * 数学定界符归一 —— 唯一真实源。
 *
 * **本模块必须保持零依赖**（连类型依赖都不要）。它同时被客户端渲染管线
 * （`markdown-client.ts`，`'use client'`）与服务端落库链路（Saga `createChangeset`、
 * Subject ZIP 导入、repair 脚本）import；后者跑在 worker / Route Handler 这类
 * Node 进程里，从 `markdown-client.ts` 取这个函数会顺带拉进整棵 React 组件树
 * （WikiLink / QuizBlock / MermaidDiagram …）。抽离的唯一目的就是切断那条依赖边。
 */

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
 *
 * **不得**与 `selectionBlocks` 同用——它改变字符串长度，会让透传到 DOM 的块级 offset 与
 * 服务端切片的原始正文错位；`renderMarkdown` 已按此约束门控。阅读页正文因此**不靠渲染端
 * 兜底**，由落库侧保证 vault 内不存在这类定界符，见
 * `docs/specs/2026-09-15-math-delimiter-write-side-normalization.md`。
 */
export function normalizeMathDelimiters(source: string): string {
  return normalizeMathDelimitersWithStats(source).text;
}

export interface MathDelimiterStats {
  /** 归一后的源码。 */
  text: string;
  /** 被改写的定界符对数（`\(…\)` 与 `\[…\]` 各算一处）。 */
  replacements: number;
}

/**
 * `normalizeMathDelimiters` 的带计数版本 —— 同一趟扫描，报告改了多少处。
 *
 * 之所以是同一个扫描器而不是另写一个探测函数：任何「哪些 `\(` 该算数」的第二份实现
 * 都会与归一逻辑漂移（尤其是保护区那几条），于是报告和实际改动对不上。
 */
export function normalizeMathDelimitersWithStats(source: string): MathDelimiterStats {
  const n = source.length;
  let out = '';
  let i = 0;
  let replacements = 0;

  /** 从 from 起找 needle，且要求其前一字符不是 `\`；找不到返回 -1。 */
  const findUnescaped = (needle: string, from: number): number => {
    let k = source.indexOf(needle, from);
    while (k !== -1 && k > 0 && source[k - 1] === '\\') k = source.indexOf(needle, k + 1);
    return k;
  };
  const isBlankTo = (from: number, to: number) => /^[ \t]*$/.test(source.slice(from, to));
  const lineStart = (pos: number) => source.lastIndexOf('\n', pos - 1) + 1;
  const lineEnd = (pos: number) => { const e = source.indexOf('\n', pos); return e === -1 ? n : e; };

  while (i < n) {
    const ch = source[i];
    const two = source.slice(i, i + 2);

    // 围栏代码块：拷到闭合围栏行末，未闭合则拷到结尾。
    if ((two === '``' || two === '~~') && source[i + 2] === ch && i === lineStart(i)) {
      const fence = ch.repeat(3);
      const close = source.indexOf('\n' + fence, i + 3);
      const stop = close === -1 ? n : lineEnd(close + 1);
      out += source.slice(i, stop); i = stop; continue;
    }
    // 行内代码：同一行内闭合才算；否则反引号是字面。
    if (ch === '`') {
      const close = source.indexOf('`', i + 1);
      const stop = close !== -1 && close < lineEnd(i) ? close + 1 : i + 1;
      out += source.slice(i, stop); i = stop; continue;
    }
    // 已有公式：$$…$$ 跨行；$…$ 同行闭合。
    if (two === '$$') {
      const close = source.indexOf('$$', i + 2);
      const stop = close === -1 ? n : close + 2;
      out += source.slice(i, stop); i = stop; continue;
    }
    if (ch === '$') {
      const close = source.indexOf('$', i + 1);
      const stop = close !== -1 && close < lineEnd(i) ? close + 1 : i + 1;
      out += source.slice(i, stop); i = stop; continue;
    }
    // `\\` 转义对（含 LaTeX 换行 `\\[1em]`）：整对拷贝，不让下一个字符参与定界符判断。
    if (two === '\\\\') { out += two; i += 2; continue; }

    if (two === '\\[' || two === '\\(') {
      const isDisplay = two === '\\[';
      const closeNeedle = isDisplay ? '\\]' : '\\)';
      const close = findUnescaped(closeNeedle, i + 2);
      if (close === -1) { out += source.slice(i); break; }
      const body = source.slice(i + 2, close).trim();
      const after = close + 2;
      if (isDisplay && isBlankTo(lineStart(i), i) && isBlankTo(after, lineEnd(after))) {
        out += `$$\n${body}\n$$`;
      } else {
        out += isDisplay ? `$$${body}$$` : `$${body}$`;
      }
      replacements += 1;
      i = after; continue;
    }

    out += ch; i += 1;
  }
  return { text: out, replacements };
}
