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

export interface MathDelimiterStats {
  /** 归一后的源码。 */
  text: string;
  /** 被改写的定界符对数（`\(…\)` 与 `\[…\]` 各算一处）。 */
  replacements: number;
  /**
   * 因容器前缀不一致而**拒绝归一、原样保留**的 `\[…\]` 对数。
   *
   * 这些位置仍会以字面文本渲染（即仍是坏的），但拒绝比猜着铺前缀安全——猜错会把公式
   * 内容整段吞掉。调用方应当把它报出来交人工处理：静默拒绝与静默改坏是同一类错误。
   */
  skipped: number;
  /**
   * 被**重铺**的跨行 `$$` 块数（形态 A：开头 `$$` 同行带内容，或闭合 `$$` 不独占行）。
   *
   * remark-math 的块级公式把开栏 `$$` 同行的文字当 **meta 丢弃**，闭合 `$$` 不独占行则块
   * 一直开到文末——`$$\begin{aligned}…\end{aligned}$$` 会让 `\begin{aligned}` 消失、后半篇
   * 正文整段被吞进一个 katex-error（2026-09-16 实测）。与 `replacements` 分开计，落库日志与
   * repair 报告才能区分「模型又吐 `\(`」和「模型又把 `$$` 贴在内容上」两种抖动。
   * 单行 `$$…$$` 是行内公式，不属于此类，不计不改。
   */
  reflowed: number;
}

/**
 * 计数的日志 / 报告片段：只列非零项，形如 `replaced 2, reflowed 1`。
 * 落库 warn 日志、ZIP 导入日志与 repair 报告共用，三处措辞不漂移。
 */
export function describeMathStats(stats: MathDelimiterStats): string {
  const parts: string[] = [];
  if (stats.replacements > 0) parts.push(`replaced ${stats.replacements}`);
  if (stats.reflowed > 0) parts.push(`reflowed ${stats.reflowed}`);
  if (stats.skipped > 0) parts.push(`skipped ${stats.skipped}`);
  return parts.join(', ');
}

/**
 * `normalizeMathDelimiters` 的带计数版本 —— 同一趟扫描，报告改了多少处。
 *
 * 之所以是同一个扫描器而不是另写一个探测函数：任何「哪些 `\(` 该算数」的第二份实现
 * 都会与归一逻辑漂移（尤其是保护区那几条），于是报告和实际改动对不上。
 */
export function normalizeMathDelimitersWithStats(source: string): MathDelimiterStats {
  return scanMathDelimiters(source);
}

/** 核查需要阅读端的公式结构，也需要把可见文字定位回原稿。只在发生替换时生成映射。 */
export function normalizeMathWithOffsets(source: string) {
  const offsets: number[] = [];
  let cursor = 0;
  const { text } = scanMathDelimiters(source, (start, end, starts, lines, prefix) => {
    while (cursor < start) offsets.push(cursor++);
    const fence = source[start + 1] === '(' ? 1 : 2;
    offsets.push(start);
    if (fence === 2) offsets.push(start + 1);
    // 新铺的换行与容器标记就近映回行首。公式内容直接从排版时留下的位置复制，不按字符猜测。
    const padding = prefix === undefined ? 0 : prefix.length + 1;
    cursor = start + 2;
    const padTo = (at: number) => {
      for (let j = padding; j > 0; j--) offsets.push(Math.max(cursor, at - j));
      cursor = at;
    };
    for (let i = 0; i < lines.length; i++) {
      padTo(start + 2 + starts[i]);
      for (let j = 0; j < lines[i].length; j++) offsets.push(cursor++);
    }
    padTo(end - 2);
    if (fence === 2) offsets.push(end - 2);
    offsets.push(end - 1);
    cursor = end;
  });
  const start = (at: number) => offsets[at] ?? cursor + at - offsets.length;
  const end = (at: number) => at ? start(at - 1) + 1 : 0;
  return { text, start, end };
}

type RecordFormula = (start: number, end: number, starts: number[], lines: string[], prefix?: string) => void;

function scanMathDelimiters(source: string, record?: RecordFormula): MathDelimiterStats {
  const n = source.length;
  let out = '';
  let i = 0;
  let replacements = 0;
  let skipped = 0;
  let reflowed = 0;

  /** 从 from 起找 needle，且要求其前一字符不是 `\`；找不到返回 -1。 */
  const findUnescaped = (needle: string, from: number): number => {
    let k = source.indexOf(needle, from);
    while (k !== -1 && k > 0 && source[k - 1] === '\\') k = source.indexOf(needle, k + 1);
    return k;
  };
  const isBlankTo = (from: number, to: number) => /^[ \t]*$/.test(source.slice(from, to));
  const lineStart = (pos: number) => source.lastIndexOf('\n', pos - 1) + 1;
  const lineEnd = (pos: number) => { const e = source.indexOf('\n', pos); return e === -1 ? n : e; };
  const layout = (inner: string, prefix: string, closesLineEnd: boolean, end: number) =>
    layoutDisplay(inner, prefix, closesLineEnd, record && ((starts, lines, blockPrefix) => record(i, end, starts, lines, blockPrefix)));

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
      // 未闭合：其后全部原样保留（流式半截内容不能被撕坏）。
      if (close === -1) { out += source.slice(i); break; }
      const inner = source.slice(i + 2, close);
      const prefix = source.slice(lineStart(i), i);
      // 单行 `$$…$$` 是行内公式（形态 B，不治）；行首有正文的跨行 `$$` 也是合法的行内公式。
      // 只有「容器前缀 + 跨行」才是 remark-math 眼里的块级公式，才有围栏独占行的要求。
      if (!inner.includes('\n') || !isContainerPrefix(prefix)) {
        out += source.slice(i, close + 2); i = close + 2; continue;
      }
      const openRest = inner.slice(0, inner.indexOf('\n'));
      const closeLine = inner.slice(inner.lastIndexOf('\n') + 1);
      const closeClean = closeLine.trim() === '' || closeLine.trimEnd() === prefix.trimEnd();
      // 闭合 `$$` 之后同行还有正文（`$$ tail`）同样让块开到文末——闭合围栏必须**整行**只有 `$$`。
      const endOfLine = lineEnd(close + 2);
      // 已闭合的围栏后可能是 CRLF。误把 CR 当正文会把数值收进开栏的元数据。
      if (openRest.trim() === '' && closeClean && /^[ \t]*\r?$/.test(source.slice(close + 2, endOfLine))) {
        // 已合规的围栏块：逐字节拷贝。
        out += source.slice(i, close + 2); i = close + 2; continue;
      }
      // 形态 A：重铺为首尾独占行的围栏，容器前缀逐行剥掉再铺回（同 `\[…\]` 的 C8 规则）。
      // 闭合后带正文时 layoutDisplay 只对单行内容给出行内形态，多行返回 null → skipped 交人工。
      const laid = layout(inner, prefix, isBlankTo(close + 2, endOfLine), close + 2);
      if (laid === null) {
        // 前缀不一致 / 多行且闭合后同行还有正文 → 原样保留、计 skipped，交人工处理。
        out += source.slice(i, close + 2); skipped += 1; i = close + 2; continue;
      }
      out += laid; reflowed += 1; i = close + 2; continue;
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
      const after = close + 2;

      if (!isDisplay) {
        // 行内 \(…\) 永远是单行、永远不含容器前缀，直接换定界符。
        const raw = source.slice(i + 2, close);
        const value = raw.trim();
        record?.(i, after, [raw.length - raw.trimStart().length], [value]);
        out += `$${value}$`;
        replacements += 1;
        i = after; continue;
      }

      // `\[` 所在行、它之前的那一段。容器块（列表缩进 / blockquote）就藏在这里：
      // 后续各行都会重复这个前缀，若不剥掉再重铺，前缀会被当成公式内容。
      const prefix = source.slice(lineStart(i), i);
      const laid = layout(source.slice(i + 2, close), prefix, isBlankTo(after, lineEnd(after)), after);
      if (laid === null) {
        // 前缀不一致 → 整对原样保留。混合缩进下怎么铺都是猜，保持字面至少不丢内容；
        // 计入 skipped 让 repair 脚本报出来，静默拒绝与静默改坏是同一类错误。
        out += source.slice(i, after);
        skipped += 1;
        i = after; continue;
      }
      out += laid;
      replacements += 1;
      i = after; continue;
    }

    out += ch; i += 1;
  }
  return { text: out, replacements, skipped, reflowed };
}

/** 纯空白，或「blockquote 标记 + 空白」——即真正的容器前缀，而非行首正文。 */
function isContainerPrefix(prefix: string): boolean {
  return /^[ \t]*(?:>[ \t]*)*$/.test(prefix);
}

/**
 * 把 `\[…\]` 之间的原始文本铺成块级 `$$` 段，**逐行重铺容器前缀**；铺不了返回 null。
 *
 * 为什么必须重铺而不是照搬：`\[` 所在行的前缀（列表缩进、`> `、`> ` + 缩进）会在后续
 * 每一行重复出现。原实现直接 `slice().trim()` 当公式体，于是：
 * - 列表里：首行缩进被 trim 吃掉、闭合 `$$` 顶格 → 容器撕开，后续正文被未闭合 math 吞掉；
 * - blockquote 里：`isBlankTo` 判 false 落到行内分支，内部行的 `> ` 被拼进 `$$…$$`。
 *   remark-math 的 flow math 把开栏 `$$` 同行的余文当 **meta 丢弃**，`>$$` 随即闭合 →
 *   **空 math 节点，公式内容整段消失**（2026-09-15 实测：`[!diagram]` 与 `[!quiz]` 里各中一处，
 *   渲染结果里公式一个字符都不剩，而 `.katex` 节点数、`katex-error` 数、字面残留三项检查全部「通过」）。
 *
 * @param raw           两个定界符之间的**原始**文本（未 trim，前缀还在）
 * @param prefix        `\[` 所在行、它之前的那一段
 * @param closesLineEnd `\]` 之后本行是否只剩空白
 */
function layoutDisplay(
  raw: string, prefix: string, closesLineEnd: boolean,
  record?: (starts: number[], lines: string[], prefix?: string) => void,
): string | null {
  const segs = raw.split('\n');

  // 与 `\[` 同行的那段没有前缀；后续各行都带前缀。
  const stripPrefix = (line: string): string | null => {
    if (line.startsWith(prefix)) return line.slice(prefix.length);
    // `> ` 前缀下的空行在源里写作 `>`，短一个字符；纯空白行同理。
    if (line.trimEnd() === prefix.trimEnd() || line.trim() === '') return '';
    return null;
  };

  let first = 0;
  let last = segs.length - 1;
  // `\[` 独占行尾 / `\]` 独占行首时，那两段只是前缀残渣，不是公式内容。
  if (segs.length > 1 && segs[0].trim() === '') first = 1;
  if (last > first && stripPrefix(segs[last]) === '') last -= 1;
  if (first > last) return null;

  const lines: string[] = [];
  const starts: number[] = [];
  let offset = first ? segs[0].length + 1 : 0;
  for (let k = first; k <= last; k += 1) {
    const stripped = k === 0 ? segs[k] : stripPrefix(segs[k]);
    if (stripped === null) return null;
    if (record) {
      starts.push(offset + segs[k].length - stripped.length);
      offset += segs[k].length + 1;
    }
    lines.push(stripped);
  }
  const initial = lines[0].length;
  lines[0] = lines[0].replace(/^[ \t]+/, '');
  if (record) starts[0] += initial - lines[0].length;
  lines[lines.length - 1] = lines[lines.length - 1].replace(/[ \t]+$/, '');
  if (lines.join('').trim() === '') return null;

  // 前缀是行首正文（`见 \[…\]`）时没有容器可维持：单行照旧走行内 `$$…$$`，
  // 多行没有安全铺法，拒绝。
  // 容器前缀 + `\]` 后本行还有正文 → 保持行内，否则会把该行切断。
  if (!isContainerPrefix(prefix) || !closesLineEnd) {
    if (lines.length !== 1) return null;
    record?.(starts, lines);
    return `$$${lines[0]}$$`;
  }
  record?.(starts, lines, prefix);
  return `$$\n${lines.map((line) => `${prefix}${line}`).join('\n')}\n${prefix}$$`;
}
