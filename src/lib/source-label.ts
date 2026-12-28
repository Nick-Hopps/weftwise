/** 写入展示缓存和识别旧截断题名共用同一上限。 */
export const SOURCE_TITLE_MAX_LENGTH = 300;

/** 信息面板只展示站点和路径。匹配来源时使用未缩写的完整地址。
 * 网络路径仅借用协议做 URL 解析，不推断链接协议、来源身份或发起请求。 */
export function sourceLabel(value: string): string {
  // 手写出处也可能直接来自截断的缓存标题。末位空格在读取时可能被 trim，
  // 不能因为没有看到 @ 就展示长度边界处无法辨认的站点或账号。
  const length = value.trim().length;
  if (length === SOURCE_TITLE_MAX_LENGTH || length === SOURCE_TITLE_MAX_LENGTH - 1) {
    value = value.replace(/(?:https?:[\\/]*|[\\/]{2})[^@\\/?#]*$/i, '…');
  }
  // 简报文件名里的主题已经过 normalizeSlug，查询标记会被删掉，参数值却会留下。
  // 展示时只保留自动命名中的时间与版本。归属仍由原始索引判断，不能根据文件名推断。
  value = value.replace(/prompt-[^\s/\\]{1,60}-(\d{8}-\d{4}(?:-v\d+)?\.md)/giu, 'prompt-$1');
  if (!/[?#@]/.test(value)) return value;
  // 地址允许路径和查询含空格，还会忽略制表符和换行，不能按首个空格截断。
  const normalized = value.replace(/[\t\r\n]/g, '');
  const first = normalized.search(/https?:|[\\/]{2}/i);
  // 站内相对路径也可有参数。先识别外层查询，避免把参数中的跳转地址当成首个地址。
  // 标题里的 C# 或 Q1? 后可能另有路径。跳过普通书名标点，查询首项不必是键值对。
  for (const { index } of normalized.matchAll(/[?#]/g)) {
    if (first >= 0 && index >= first) break;
    const suffix = normalized.slice(index + 1);
    let start = index;
    while (start > 0 && !/[\s?#]/.test(normalized[start - 1])) start--;
    const attached = /^\S/.test(suffix);
    // 查询可以没有路径、首项为空或含空格。每次只检查当前分隔符到下一个之间的内容，
    // 避免因后面的网址带参数而把前面的 C#、Q1? 当成路径。
    const part = /^[^?#]*/.exec(suffix)![0];
    // 等号两边的空格也可能属于地址。保留书名中形如 “Q1? x = y” 的单变量等式，
    // 后面若还有第二个参数或等号，整段按查询处理。
    const equation = index > 0 && /^\s+\p{L}\s+=\s+[\p{L}\p{N}](?:\s[^=&]*)?$/u.test(part);
    const parameter = (part.includes('=') && !equation) || /^\s*[^\s=&]+&/.test(part);
    if (index === 0 || attached || parameter || /[\\/]/.test(normalized.slice(start, index))) {
      const base = normalized.slice(0, index);
      return (base.includes('@') ? '' : base) + '…';
    }
  }
  if (first < 0) return value;
  const raw = normalized.slice(first);
  if (!/[?#@]/.test(raw)) return value;
  const prefix = normalized.slice(0, first);
  const relative = /^[\\/]{2}/.test(raw);
  try {
    const url = new URL(relative ? 'https:' + raw : raw);
    // URL 会自动删去默认端口，原来没有协议的网络路径不能因此丢掉显式的 443。
    const host = relative && !url.port && raw.includes(':443') ? new URL('http:' + raw).host : url.host;
    const origin = relative ? '//' + host : url.origin;
    // 混写多个地址时，后一个地址的身份信息可能被当成前一个的路径。
    if (/https?:|\/\/|@/i.test(url.pathname)) return prefix + origin + '…';
    return prefix + origin + url.pathname + (/[?#]/.test(raw) ? '…' : '');
  } catch {
    return prefix + '…';
  }
}

/** 明确路径只匹配原件。路径缺失、指向另一主题或是网络路径时，不能退到同名标题。 */
export function localSourceMatches<T extends { name: string; title?: string }>(
  items: readonly T[], entry: string, subjectSlug?: string | null,
): T[] {
  const path = entry.replaceAll('\\', '/');
  if (/^(?:https?:|(?:[\w+.-]+:)?\/\/)/i.test(path)) return [];
  const files = items.filter(({ name }) => path === name || path === 'raw/' + name
    || (subjectSlug && path === 'raw/' + subjectSlug + '/' + name));
  if (files.length || /^(?:raw\/|\.{0,2}\/)/.test(path)) return files;
  return items.filter(item => item.title === entry);
}
