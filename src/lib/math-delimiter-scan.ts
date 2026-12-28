/**
 * 定界符、行界与原稿偏移的零依赖扫描核心。不得导入任何模块，包括类型。
 * Markdown 代码范围由 math-delimiters.ts 给出，Node 端与阅读器共用。
 */
export interface CodeRange { start: number; end: number; kind: 'inline' | 'fenced' | 'indented' }
export interface DisplayFence { width: number; close: number; to: number; preserve: boolean; beforeLone?: boolean }
interface Regions { from: number; code: CodeRange[]; display?: Map<number, DisplayFence>; listMarkers?: Set<number>; confirmed?: Map<number, number> }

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

export function scanMathWithOffsets(source: string, regions: Regions) {
  const offsets: number[] = [];
  let cursor = 0;
  const { text } = scanMathDelimiters(source, regions, (start, end, starts, lines, padding) => {
    while (cursor < start) offsets.push(cursor++);
    const fence = source[start + 1] === '(' ? 1 : 2;
    offsets.push(start);
    if (fence === 2) offsets.push(start + 1);
    // 新铺的换行与容器标记就近映回行首。公式内容直接从排版时留下的位置复制，不按字符猜测。
    cursor = start + 2;
    const padTo = (at: number, line: number) => {
      for (let j = padding?.[line] ?? 0; j > 0; j--) offsets.push(Math.max(cursor, at - j));
      cursor = at;
    };
    for (let i = 0; i < lines.length; i++) {
      padTo(start + 2 + starts[i], i);
      for (let j = 0; j < lines[i].length; j++) offsets.push(cursor++);
    }
    padTo(end - 2, lines.length);
    if (fence === 2) offsets.push(end - 2);
    offsets.push(end - 1);
    cursor = end;
  });
  const start = (at: number) => offsets[at] ?? cursor + at - offsets.length;
  const end = (at: number) => at ? start(at - 1) + 1 : 0;
  return { text, start, end };
}

type RecordFormula = (start: number, end: number, starts: number[], lines: string[], padding?: number[]) => void;

/** 跳过转义和同一行内完整的 \verb、\verb*。与 KaTeX 一致，星号形式允许字母作界符。
 * 先识别整个字面片段，其中的美元符号、括号和百分号不参与外层公式的扫描。 */
export function texTokens() {
  return /\\verb(?:\*([^\r\n]).*?\1|([^*a-zA-Z\r\n]).*?\2)|\\[\\%$()[\]{}]|\$\$|[%{}]/g;
}

export function scanMathDelimiters(source: string, { from, code, display, listMarkers, confirmed }: Regions, record?: RecordFormula): MathDelimiterStats {
  const n = source.length;
  let out = source.slice(0, from);
  let i = from;
  let replacements = 0;
  let skipped = 0;
  let reflowed = 0;

  /** 续行只对真实列表的标记补齐内容列。段落里的 “2. ” 可能仍是普通文字。 */
  const continuationPrefix = (prefix: string) => {
    if (isContainerPrefix(prefix)) return prefix;
    const next = prefix.replace(/(?<![^ \t>])(?:[-+*]|\d{1,9}[.)])(?=[ \t])/g,
      (mark, offset) => listMarkers?.has(i - prefix.length + offset) ? ' '.repeat(mark.length + Number(prefix[offset - 1] === '>')) : mark);
    return isContainerPrefix(next) ? next : prefix;
  };

  // 块内 TeX 注释一直到行尾。跳过其中形似闭栏的文字，也要先消费成对反斜杠与转义的 %。
  // 原稿可能把定界符直接接在百分号或注释之后。若没有独立闭栏，保留该退路，避免吞掉下一段。
  const closing = (needle: string, from: number) => {
    const tokens = texTokens();
    let depth = 0;
    tokens.lastIndex = from;
    let fallback = -1;
    let probe = index;
    let token: RegExpExecArray | null;
    while ((token = tokens.exec(source))) {
      if (fallback >= 0) {
        // 试探后续闭栏时也跳过已在公式内结束的行内标记。试探失败时仍须完整保护后文的代码。
        probe = protectedIndex(probe, token.index, true);
        if ((needle === '\\]' && token[0] === '\\[') || (code[probe] && token.index >= code[probe].start)) return fallback;
      }
      if (token[0] === '{') depth++;
      if (token[0] === '}') depth = Math.max(0, depth - 1);
      // \text{$a$$b$} 中相邻的两个数学段落没有结束外层公式。
      if (token[0] === '$$' && depth && token.index !== display?.get(i)?.close) continue;
      if (token[0] === needle) {
        if (fallback >= 0 && needle === '$$' && display?.get(i)?.beforeLone && !/\s/.test(source[fallback - 1])) return fallback;
        return token.index;
      }
      if (token[0] !== '%' || needle === '\\)') continue;
      const at = tokens.lastIndex;
      while (tokens.lastIndex < n && !/[\r\n]/.test(source[tokens.lastIndex])) tokens.lastIndex++;
      const comment = source.slice(at, tokens.lastIndex);
      const offset = comment.indexOf(needle);
      if (offset < 0) continue;
      if (token.index < lineEnd(i) && (needle === '$$' || !isContainerPrefix(continuationPrefix(source.slice(lineStart(i), i))))) {
        return at + offset;
      }
      if (fallback < 0) fallback = at + offset;
    }
    return fallback;
  };
  const isBlankTo = (from: number, to: number) => /^[ \t]*$/.test(source.slice(from, to));
  // Markdown 的三种行尾都表示行界。计算位置始终使用原始 UTF-16 偏移。
  // 扫描位置只前进，复用当前行边界，避免对公式密集的同一行重复扫描。
  const newline = /\r\n?|\n/g;
  let startOfLine = 0;
  let cachedEnd = -1;
  const lineEnd = (pos: number) => {
    if (pos > cachedEnd) {
      startOfLine = pos;
      while (startOfLine > cachedEnd + 1 && source[startOfLine - 1] !== '\n' && source[startOfLine - 1] !== '\r') startOfLine--;
      newline.lastIndex = pos;
      cachedEnd = newline.exec(source)?.index ?? n;
    }
    return cachedEnd;
  };
  const lineStart = (pos: number) => {
    lineEnd(pos);
    return startOfLine;
  };
  const layout = (inner: string, prefix: string, end: number, eol: number, extraOpen = 0, markerEnd = end) => {
    // 同行写完的原生块没有内部行尾，取当前行或上一行的行尾。
    const start = lineStart(i);
    const adjacent = eol < n ? source.slice(eol, eol + 2) : source.slice(Math.max(0, start - 2), start);
    const fallback = (eol < n ? /^\r\n?|^\n/ : /\r\n?$|\n$/).exec(adjacent)?.[0] ?? '\n';
    const independent = isBlankTo(markerEnd, eol);
    // 初稿要求生成块级公式时，阅读器必须确实把原稿的两个标记配成了同一个块。
    // 列表退出、引用缺位、段落续行等情形都不能仅凭前缀报告成功。
    if (independent && isContainerPrefix(prefix) && confirmed && confirmed.get(i) !== end - 2) return null;
    return layoutDisplay(inner, prefix, independent, fallback,
      record && ((starts, lines, padding) => record(i + extraOpen, end, starts, lines, padding)));
  };

  let index = 0;
  let block = code[index];
  // 先打开的公式可包含行内代码形状的文字或注释。块公式可有空行和缩进，不能错把闭栏当开栏。
  const protectedIndex = (at: number, close: number, isDisplay: boolean) => {
    for (; at < code.length && close >= code[at].start; at++) {
      const range = code[at];
      if (range.kind === 'inline' && range.end <= close) continue;
      if (isDisplay && range.kind === 'indented' && isContainerPrefix(continuationPrefix(source.slice(lineStart(i), i)))) continue;
      break;
    }
    return at;
  };
  while (i < n) {
    while (block && i >= block.end) block = code[++index];
    if (block && i >= block.start) {
      out += source.slice(i, block.end);
      i = block.end;
      block = code[++index];
      continue;
    }
    const ch = source[i];
    const two = source.slice(i, i + 2);

    // 已有公式：$$…$$ 跨行；$…$ 同行闭合。
    if (two === '$$') {
      const pair = display?.get(i);
      if (pair?.preserve) {
        out += source.slice(i, pair.to);
        i = pair.to;
        continue;
      }
      const width = pair?.width ?? 2;
      let close = width > 2 && pair && pair.close >= 0 ? pair.close : closing('$$', i + width);
      index = protectedIndex(index, close, true);
      block = code[index];
      // 未闭合：其后全部原样保留（流式半截内容不能被撕坏）。
      if (close === -1 || (block && close >= block.start)) {
        const stop = block?.start ?? n;
        out += source.slice(i, stop); i = stop; continue;
      }
      let inner = source.slice(i + width, close);
      const prefix = continuationPrefix(source.slice(lineStart(i), i));
      // 单行 `$$…$$` 是行内公式（形态 B，不治）；行首有正文的跨行 `$$` 也是合法的行内公式。
      // 只有「容器前缀 + 跨行」才是 remark-math 眼里的块级公式，才有围栏独占行的要求。
      const firstBreak = inner.search(/[\r\n]/);
      if (firstBreak === -1 || !isContainerPrefix(prefix)) {
        out += source.slice(i, close + 2); i = close + 2; continue;
      }
      const openRest = inner.slice(0, firstBreak);
      const closeLine = source.slice(lineStart(close), close);
      let stop = close + 2;
      while (source[stop] === '$') stop++;
      if (pair && isContainerPrefix(closeLine) && isBlankTo(stop, lineEnd(stop))) {
        // 闭栏看似独立，实际可能已经退出列表，或缩进过深而仍是公式内容。
        if (pair.close < 0) {
          stop = Math.max(pair.to, display?.get(close)?.to ?? stop);
          out += source.slice(i, stop); skipped += 1; i = stop; continue;
        }
        close = pair.close;
        stop = pair.to;
        inner = source.slice(i + width, close);
      }
      const closeClean = pair?.close === close || (isContainerPrefix(closeLine)
        && (closeLine.trim() === '' || closeLine.trimEnd() === prefix.trimEnd()));
      // 闭合 `$$` 之后同行还有正文（`$$ tail`）同样让块开到文末——闭合围栏必须**整行**只有 `$$`。
      const endOfLine = lineEnd(stop);
      // 未闭合块的末尾若只多了行内分隔字符，按等长空格重铺，后文偏移不变。
      // 同行还有正文时仍按原规则处理。初稿须通过阅读器的闭合检查。
      const tail = source.slice(stop, endOfLine);
      const padding = pair && pair.close < 0 && /[\u2028\u2029]/.test(tail) && /^[ \t\u2028\u2029]+$/.test(tail)
        ? tail.replace(/[\u2028\u2029]/g, ' ') : '';
      const standalone = isBlankTo(stop, endOfLine);
      // 块级闭栏不能比开栏更窄。内容收为行内公式时两侧标记必须等宽。
      if (stop - close < width || (!standalone && !padding && stop - close !== width)) {
        out += source.slice(i, stop); skipped += 1; i = stop; continue;
      }
      if (/^[ \t]*$/.test(openRest) && closeClean && standalone) {
        // 已合规的围栏块：逐字节拷贝。
        out += source.slice(i, stop); i = stop; continue;
      }
      // 形态 A：重铺为首尾独占行的围栏，容器前缀逐行剥掉再铺回（同 `\[…\]` 的 C8 规则）。
      // 闭合后带正文时 layoutDisplay 只对单行内容给出行内形态，多行返回 null → skipped 交人工。
      // 只改动紧邻内容的两个美元符号，保留两端多出的标记，后面的偏移仍以原稿为准。
      const laid = layout(inner, prefix, close + 2, endOfLine, width - 2, stop + padding.length);
      if (laid === null) {
        // 前缀不一致 / 多行且闭合后同行还有正文 → 原样保留、计 skipped，交人工处理。
        out += source.slice(i, stop); skipped += 1; i = stop; continue;
      }
      out += source.slice(i, i + width - 2) + laid + source.slice(close + 2, stop) + padding;
      reflowed += 1; i = stop + padding.length; continue;
    }
    if (ch === '$') {
      const close = source.indexOf('$', i + 1);
      const stop = close !== -1 && close < lineEnd(i) ? close + 1 : i + 1;
      out += source.slice(i, stop); i = stop; continue;
    }
    // `\\` 转义对（含 LaTeX 换行 `\\[1em]`）：整对拷贝，不让下一个字符参与定界符判断。
    if (two === '\\\\' || two === '\\$') { out += two; i += 2; continue; }

    if (two === '\\[' || two === '\\(') {
      const isDisplay = two === '\\[';
      const closeNeedle = isDisplay ? '\\]' : '\\)';
      const close = closing(closeNeedle, i + 2);
      index = protectedIndex(index, close, isDisplay);
      block = code[index];
      if (close === -1 || (block && close >= block.start)) {
        const stop = block?.start ?? n;
        out += source.slice(i, stop); i = stop; continue;
      }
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
      const original = source.slice(lineStart(i), i);
      const prefix = close > lineEnd(i) ? continuationPrefix(original) : original;
      const closingPrefix = source.slice(lineStart(close), close);
      // 原生定界符还没有对应的 math 节点。独占一行的闭栏也须保留列表或引用前缀。
      const detached = isContainerPrefix(prefix) && isContainerPrefix(closingPrefix)
        && !closingPrefix.startsWith(prefix) && !(prefix.endsWith('> ') && closingPrefix === prefix.slice(0, -1));
      const laid = detached ? null : layout(source.slice(i + 2, close), prefix, after, lineEnd(after));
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
 * @param fallback      原生块仅占一行时新增围栏的换行符
 */
function layoutDisplay(
  raw: string, prefix: string, closesLineEnd: boolean, fallback: string,
  record?: (starts: number[], lines: string[], padding?: number[]) => void,
): string | null {
  const segs = raw.split(/\r\n?|\n/);
  const breaks = raw.match(/\r\n?|\n/g) ?? [];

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
  const lastLine = stripPrefix(segs[last]);
  if (last > first && lastLine !== null && /^[ \t\u2028\u2029]*$/.test(lastLine)) last -= 1;
  if (first > last) return null;

  const lines: string[] = [];
  const starts: number[] = [];
  let offset = first && breaks[0] ? segs[0].length + breaks[0].length : 0;
  for (let k = first; k <= last; k += 1) {
    const stripped = k === 0 ? segs[k] : stripPrefix(segs[k]);
    if (stripped === null) return null;
    if (record) {
      starts.push(offset + segs[k].length - stripped.length);
      offset += segs[k].length + (breaks[k]?.length ?? 0);
    }
    lines.push(stripped);
  }
  const initial = lines[0].length;
  // 只移除紧贴标记的分隔字符，不在公式体内把它们展开为换行，否则会提前终止注释。
  lines[0] = lines[0].replace(/^[ \t\u2028\u2029]+/, '');
  if (record) starts[0] += initial - lines[0].length;
  lines[lines.length - 1] = lines[lines.length - 1].replace(/[ \t\u2028\u2029]+$/, '');
  const content = lines.join('\n').trim();
  if (content === '') return null;
  // 自测题里独立的分隔线决定答案从哪一行折叠。仅包住分隔线的原生块不可把它吞入公式。
  if (prefix.includes('>') && /^(?:-(?:[ \t]*-){2,}|\*(?:[ \t]*\*){2,}|_(?:[ \t]*_){2,})$/.test(content)) return null;

  // 前缀是行首正文（`见 \[…\]`）时没有容器可维持：单行照旧走行内 `$$…$$`，
  // 多行没有安全铺法，拒绝。
  // 容器前缀 + `\]` 后本行还有正文 → 保持行内，否则会把该行切断。
  if (!isContainerPrefix(prefix) || !closesLineEnd) {
    if (lines.length !== 1) return null;
    record?.(starts, lines);
    return `$$${lines[0]}$$`;
  }
  // 逐行保留混合行尾。新增的围栏换行取最近的原始行尾，映射按各自的实际长度填充。
  const separators = lines.map((_, index) => (breaks[first + index - 1] ?? breaks[0] ?? fallback) + prefix);
  separators.push((breaks[last] ?? breaks.at(-1) ?? fallback) + prefix);
  record?.(starts, lines, separators.map(s => s.length));
  return '$$' + lines.map((line, index) => separators[index] + line).join('') + separators[lines.length] + '$$';
}
