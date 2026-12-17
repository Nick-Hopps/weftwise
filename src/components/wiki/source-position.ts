import type { PageSourceDoc } from '@/lib/contracts';

function normalize(value: string) {
  return value.trim().replace(/\s+/g, ' ');
}

function searchable(doc: PageSourceDoc) {
  return (
    !doc.truncated &&
    !doc.readerTextTruncated &&
    (doc.format === 'text' || doc.format === 'markdown' || !!doc.sourceUrl)
  );
}

/** 原始文件只用于推荐打开哪一份。定位始终以该文件的可见文字为准。 */
export function suggestedSource(docs: PageSourceDoc[], quote: string) {
  const needle = normalize(quote);
  if (needle.replace(/\s/g, '').length < 8) return;
  const matches = docs.filter((doc) => searchable(doc) && doc.text && normalize(doc.text).includes(needle));
  return matches.length === 1 ? matches[0] : undefined;
}

/** 只折叠空白，不做模糊匹配。记录每段非空白文本的 DOM 坐标，不改动渲染树。 */
export function findSourceRange(root: HTMLElement, quote: string): Range | null {
  const needle = normalize(quote);
  if (needle.replace(/\s/g, '').length < 8) return null;
  const runs: { node: Text; offset: number; start: number; end: number }[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let value = '',
    space = false;
  let block: Element | null = null;
  for (let item = walker.nextNode(); item; item = walker.nextNode()) {
    const node = item as Text;
    const parent = node.parentElement;
    if (!parent || parent.closest('[hidden],[aria-hidden="true"],.katex-mathml,style,script,button')) continue;
    const next = parent.closest('p,pre,li,th,td,h1,h2,h3,h4,h5,h6,blockquote');
    if (next !== block) space = true;
    block = next;
    const parts = /\S+/g;
    let token;
    let end = 0;
    while ((token = parts.exec(node.data)) !== null) {
      if (value && (space || token.index > end)) value += ' ';
      const start = value.length;
      value += token[0];
      runs.push({ node, offset: token.index, start, end: value.length });
      space = false;
      end = parts.lastIndex;
    }
    if (end < node.length) space = true;
  }
  const start = value.indexOf(needle);
  if (start < 0 || value.indexOf(needle, start + 1) !== -1) return null;
  const end = start + needle.length;
  const first = runs.find((run) => run.end > start);
  const last = runs.find((run) => run.end >= end);
  if (!first || !last) return null;
  const range = document.createRange();
  range.setStart(first.node, first.offset + start - first.start);
  range.setEnd(last.node, last.offset + end - last.start);
  return range;
}
