import { extractWikiLinks } from './wikilinks';

// 仅用于命令面板。先移除页头和不可见的链接目标，最后才截取命中处。
function readable(raw: string): string {
  let text = raw.replace(/^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/, '')
    .replace(/^[ \t]*(?:```|~~~)[^\n]*$/gm, ' ')
    .replace(/\$\$[\s\S]*?\$\$|\$[^$\n]+\$/g, ' ');
  const parts: string[] = [];
  let from = 0;
  for (const link of extractWikiLinks(text)) {
    parts.push(text.slice(from, link.position.start), link.alias || link.rawTitle);
    from = link.position.end;
  }
  text = parts.join('') + text.slice(from);
  return text
    .replace(/!?\[([^\]\n]*)\]\([^\n)]*\)/g, '$1')
    .replace(/https?:\/\/[^\s]+/gi, ' ')
    .replace(/<\/?[A-Za-z][\w:-]*(?:\s+[^<>\n]*)?\s*\/?>/g, '')
    .replace(/^\s*(?:[>#]+\s*)?(?:\[![\w-]+\]\s*)?/gm, '')
    .replace(/^[ \t|:-]*\|[ \t|:-]*$/gm, ' ')
    .replace(/\|/g, ' ').replace(/\*\*|__|~~|`/g, '')
    .replace(/\s+/g, ' ').trim();
}

const OPEN = '\uE000';
const CLOSE = '\uE001';
const LENGTH = 158;

/** FTS5 仅插入私用字符。输出仍交由 parseSearchSnippet 作为 React 文本渲染。 */
export function searchPreview(summary: string, markedBody: string, titleHit: boolean): string {
  const intro = readable(summary);
  const body = titleHit && intro ? '' : readable(markedBody);
  const useBody = body.includes(OPEN) || !intro;
  const text = useBody ? body : intro;
  const focus = text.indexOf(OPEN);
  const start = Math.max(0, focus - 44);
  const excerpt = text.slice(start, start + LENGTH);
  const highlighted = excerpt.replace(/\uE000([^\uE001]*)\uE001/g, '<mark>$1</mark>')
    .replaceAll(OPEN, '').replaceAll(CLOSE, '');
  return (start ? '…' : '') + highlighted + (start + LENGTH < text.length ? '…' : '');
}
