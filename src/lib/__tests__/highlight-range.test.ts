// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { findQuoteRange, linkTextPoint } from '../highlight-range';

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

describe('隐式链接改用目录标题后的高亮定位', () => {
  const title = '<a><span data-wiki-literal="memory-model">内存模型</span></a>';
  it('旧高亮按原词序定位，不被标题新增的重名词抢走，跨链接高亮仍覆盖原来的范围', () => {
    const el = block(title + '与内存模型的代价，另见 ' + title + '。');
    const label = el.querySelector('span')!.firstChild!;
    const match = findQuoteRange(el, '内存模型', 0)!;
    expect(match.toString()).toBe('内存模型');
    expect(match.startContainer).not.toBe(label);
    expect(findQuoteRange(el, 'memory-model', 1)?.toString()).toBe('内存模型');
    expect(findQuoteRange(el, 'memory-model与内存模型', 0)?.toString()).toBe('内存模型与内存模型');
    expect(findQuoteRange(el, '另见 memory-model。', 0)?.toString()).toBe('另见 内存模型。');
  });

  it('旧标签选区只在同一个链接内匹配，找不到不涂到后面的普通词上', () => {
    const el = block('参见 ' + title + ' 和 model。');
    expect(findQuoteRange(el, 'model', 0)).toBeNull();
    expect(findQuoteRange(el, 'model', 1)?.toString()).toBe('model');
  });

  it('新高亮同时记住原始坐标和标签内偏移。前一链接改名后也能定位到同一处', () => {
    const el = block(title + '和' + title + '。');
    const anchor = linkTextPoint(el, 7);
    expect(anchor).toEqual({ offset: 13, inset: 2 });
    const second = el.querySelectorAll('span')[1].firstChild;
    expect(findQuoteRange(el, '模型', 1, anchor)?.startContainer).toBe(second);
    el.querySelector('span')!.textContent = '不同的长标题';
    const range = findQuoteRange(el, '模型', 1, anchor);
    expect(range?.startContainer).toBe(second);
    expect(range?.toString()).toBe('模型');
    expect(findQuoteRange(el, '模型', 1, { offset: 13, inset: 92 })).toBeNull();
    el.querySelectorAll('span')[1].textContent = '改名';
    expect(findQuoteRange(el, '模型', 1, anchor)).toBeNull();
  });

  it('投影跳过临时题和不可见 MathML，普通段落保持旧契约', () => {
    const el = block('<span data-md-transient>不参与</span><i class="katex-mathml">源码</i>' + title + '后文');
    expect(linkTextPoint(el, 4)).toEqual({ offset: 12, inset: 0 });
    expect(findQuoteRange(el, '后文', 0, linkTextPoint(el, 4))?.toString()).toBe('后文');
    expect(linkTextPoint(block('普通文本'), 0)).toBeUndefined();
  });


  it.each([
    ['内存模型', '内存', '模型', '内存模型'],
    ['内存', '内存模型', '模型', '内存模型'],
    ['内存模型', '内存', '模型', '参见内存模型'],
    ['内存', '内存模型', '模型', '参见内存模型'],
  ])('标题从 %s 变为 %s 时，不能把相邻的 %s 错当作原选区的尾部（%s）', (oldName, newName, suffix, quote) => {
    const el = block('参见<span data-wiki-literal="memory">' + oldName + '</span>' + suffix);
    const start = el.textContent!.indexOf(quote);
    const point = linkTextPoint(el, start, quote.length);
    expect(findQuoteRange(el, quote, 0, point)?.toString()).toBe(quote);
    el.querySelector('span')!.textContent = newName;
    expect(el.textContent!.includes(quote)).toBe(true);
    expect(findQuoteRange(el, quote, 0, point)).toBeNull();
  });

  it('只要首尾仍指同一段原文，前面的标题变化不影响跨链接选区', () => {
    const el = block(title + '参见' + title + '以及例子');
    const point = linkTextPoint(el, 5, 7);
    el.querySelector('span')!.textContent = '改名后的长标题';
    expect(findQuoteRange(el, '见内存模型以及', 0, point)?.toString()).toBe('见内存模型以及');
  });
});
