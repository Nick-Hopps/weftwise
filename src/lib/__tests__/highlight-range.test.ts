// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { findQuoteRange } from '../highlight-range';

function block(html: string): HTMLElement {
  const el = document.createElement('p');
  el.innerHTML = html;
  document.body.appendChild(el);
  return el;
}

describe('findQuoteRange', () => {
  it('单文本节点内命中首次出现', () => {
    const el = block('切线空间由 TBN 基定义。');
    const range = findQuoteRange(el, 'TBN 基', 0)!;
    expect(range).not.toBeNull();
    expect(range.toString()).toBe('TBN 基');
  });

  it('按 occurrence 命中第二次出现', () => {
    const el = block('重复词甲，重复词乙。');
    const range = findQuoteRange(el, '重复词', 1)!;
    expect(range.toString()).toBe('重复词');
    // 起点应落在第二次出现处（其后紧跟「乙」）。
    const after = el.textContent!.slice(el.textContent!.indexOf('重复词', 1) + 3, el.textContent!.indexOf('重复词', 1) + 4);
    expect(after).toBe('乙');
  });

  it('跨 inline 元素边界的选区也能构造 Range', () => {
    const el = block('切线空间由 <strong>TBN</strong> 基定义。');
    const range = findQuoteRange(el, 'TBN 基', 0)!;
    expect(range).not.toBeNull();
    expect(range.toString()).toBe('TBN 基');
  });

  it('occurrence 越界 → null', () => {
    const el = block('只出现一次的词。');
    expect(findQuoteRange(el, '一次', 3)).toBeNull();
  });

  it('quote 已不在块内（正文改写）→ null，不猜近似位置', () => {
    const el = block('改写后的段落内容。');
    expect(findQuoteRange(el, '原来的词', 0)).toBeNull();
  });

  it('空 quote → null', () => {
    const el = block('任意内容。');
    expect(findQuoteRange(el, '', 0)).toBeNull();
  });
});
