import type { EditorSnapshot, ReadingLocation } from '@/lib/contracts';

export type EditorView = 'edit' | 'split' | 'preview';
export interface EditorDraft {
  base: EditorSnapshot;
  /** 请求的编辑地址保持不变，版本基准则会在用户核对后指向移动后的文章。 */
  requestedSlug?: string;
  text: string;
  cursor: number;
  ratio: number;
}

function key(subjectId: string, slug: string) {
  return 'wiki:draft:' + JSON.stringify([subjectId, slug]);
}
export function getDraft(subjectId: string, slug: string): EditorDraft | null {
  try {
    const draft = JSON.parse(sessionStorage.getItem(key(subjectId, slug)) ?? 'null');
    if (
      draft?.base?.subjectId !== subjectId ||
      typeof draft.base.slug !== 'string' ||
      (draft.requestedSlug ?? draft.base.slug) !== slug ||
      typeof draft.text !== 'string' ||
      typeof draft.base.raw !== 'string' ||
      typeof draft.base.title !== 'string' ||
      !/^[a-f0-9]{64}$/.test(draft.base.version) ||
      !Number.isInteger(draft.cursor) ||
      !Number.isFinite(draft.ratio)
    )
      return null;
    return draft;
  } catch {
    return null;
  }
}
export function storeDraft(draft: EditorDraft) {
  try {
    sessionStorage.setItem(key(draft.base.subjectId, draft.requestedSlug ?? draft.base.slug), JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}
export function removeDraft(base: EditorSnapshot, saved?: string, requestedSlug = base.slug) {
  try {
    const current = getDraft(base.subjectId, requestedSlug);
    if (saved !== undefined && (current?.text !== saved || current.base.version !== base.version)) return;
    sessionStorage.removeItem(key(base.subjectId, requestedSlug));
  } catch {
    /* 禁用存储时由内存中的草稿继续工作。 */
  }
}

export function editorHeader(source: string) {
  const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(source);
  return header?.index === 0 ? header : null;
}

/** 每边只取一个连续改动区间。多处改动合成外包区间，宁可让人比较，也不猜测重叠处意图。 */
function changedLines(lines: string[], next: string[]) {
  let start = 0;
  while (start < lines.length && lines[start] === next[start]) start++;
  let end = lines.length,
    tail = next.length;
  while (end > start && tail > start && lines[end - 1] === next[tail - 1]) {
    end--;
    tail--;
  }
  return { start, end, lines: next.slice(start, tail) };
}

export function mergeNonOverlapping(base: string, mine: string, latest: string) {
  if (mine === latest || latest === base) return mine;
  if (base === mine) return latest;
  const lines = base.split('\n');
  const [left, right] = [changedLines(lines, mine.split('\n')), changedLines(lines, latest.split('\n'))].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  );
  if (left.end > right.start || left.start === right.start) return null;
  return [
    ...lines.slice(0, left.start),
    ...left.lines,
    ...lines.slice(left.end, right.start),
    ...right.lines,
    ...lines.slice(right.end),
  ].join('\n');
}

interface CompareRow {
  local?: string;
  remote?: string;
  changed?: boolean;
  omitted?: number;
}

/** 最长公共子序列只用于展示，保留相隔较远的修改之间的未改动片段。超出上限直接看全文。 */
export function comparisonLines(mine: string, latest: string): CompareRow[] | null {
  if (mine.length + latest.length > 400_000) return null;
  const left = mine.split('\n'),
    right = latest.split('\n');
  const n = left.length,
    m = right.length;
  if (n + m > 4000 || (n + 1) * (m + 1) > 1_000_000) return null;
  const length = new Uint16Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) {
      length[at(i, j)] =
        left[i] === right[j]
          ? length[at(i + 1, j + 1)] + 1
          : Math.max(length[at(i + 1, j)], length[at(i, j + 1)]);
    }
  const rows: CompareRow[] = [];
  let i = 0,
    j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && left[i] === right[j]) {
      const start = i;
      while (i < n && j < m && left[i] === right[j]) {
        i++;
        j++;
      }
      const common = (line: string) => ({ local: line, remote: line });
      if (i - start <= 5) rows.push(...left.slice(start, i).map(common));
      else
        rows.push(
          ...left.slice(start, start + 2).map(common),
          { omitted: i - start - 4 },
          ...left.slice(i - 2, i).map(common),
        );
      continue;
    }
    const l = i,
      r = j;
    while ((i < n || j < m) && left[i] !== right[j]) {
      if (j === m || (i < n && length[at(i + 1, j)] >= length[at(i, j + 1)])) i++;
      else j++;
    }
    for (let k = 0; k < Math.max(i - l, j - r); k++) {
      rows.push({
        changed: true,
        local: l + k < i ? left[l + k] : undefined,
        remote: r + k < j ? right[r + k] : undefined,
      });
    }
  }
  return rows;
}

export function wrapEditorSelection(
  value: string,
  start: number,
  end: number,
  prefix: string,
  suffix: string,
  placeholder: string,
) {
  const selection = value.slice(start, end) || placeholder;
  const before = value.slice(0, start);
  const left = prefix.startsWith('\n') && (!before || before.endsWith('\n')) ? prefix.slice(1) : prefix;
  const from = before.length + left.length;
  return {
    text: before + left + selection + suffix + value.slice(end),
    start: from,
    end: from + selection.length,
  };
}

type Destination = 'reader' | 'editor';
let last: { key: string; expires: number; position: ReadingLocation } | undefined;
export function carryReadingPosition(
  to: Destination,
  subjectId: string,
  slug: string,
  position: ReadingLocation,
) {
  last = { key: JSON.stringify([to, subjectId, slug]), expires: Date.now() + 30000, position };
}
export function takeReadingPosition(to: Destination, subjectId: string, slug: string) {
  if (!last || last.expires < Date.now() || last.key !== JSON.stringify([to, subjectId, slug])) return null;
  const value = last.position;
  last = undefined;
  return value;
}
