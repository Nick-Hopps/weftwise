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

describe('findQuoteRange 与 KaTeX 混排', () => {
  function katexBlock(): HTMLElement {
    return block(
      '形如 <span class="katex">'
      + '<span class="katex-mathml"><math><mi>A</mi><mo>=</mo><mi>b</mi><annotation>A=b</annotation></math></span>'
      + '<span class="katex-html" aria-hidden="true"><span class="mord">A</span><span class="mspace"></span><span class="mrel">=</span><span class="mord">b</span></span>'
      + '</span> 的方程',
    );
  }

  it('quote 为可见文本（不含 MathML 重复与源码）即可命中', () => {
    const el = katexBlock();
    const range = findQuoteRange(el, '形如 A=b 的', 0)!;
    expect(range).not.toBeNull();
    // Range 应从「形」开始、到「的」结束
    expect(range.startContainer.textContent).toBe('形如 ');
    expect(range.endContainer.textContent).toBe(' 的方程');
  });

  it('含 MathML 重复的旧式 quote 不再命中（投影已切换）', () => {
    const el = katexBlock();
    expect(findQuoteRange(el, '形如 A=bA=bA=b 的', 0)).toBeNull();
  });
});
