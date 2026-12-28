import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';

// 与 markdown-client.test.ts 同理：WikiLink 依赖浏览器/路由上下文，替换成纯 <a>。
vi.mock('@/components/wiki/wiki-link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children }: { href?: string; children?: unknown }) =>
      React.createElement('a', { href }, children as React.ReactNode),
  };
});

import { renderMarkdown, normalizeMathDelimiters } from '../markdown-client';
import { normalizeMathDelimitersWithStats } from '../math-delimiters';

const toHtml = (el: ReactElement) => renderToStaticMarkup(el);

describe('normalizeMathDelimiters — 纯函数', () => {
  it('独占成行的 \\[…\\] → 独占成行的 $$…$$', () => {
    expect(normalizeMathDelimiters('前文\n\\[\nE=mc^2\n\\]\n后文')).toBe(
      '前文\n$$\nE=mc^2\n$$\n后文',
    );
  });

  it('嵌在行内的 \\[…\\] → 行内 $$…$$（不拆段，避免撕裂列表/引用/表格）', () => {
    expect(normalizeMathDelimiters('- 项目 \\[ x=1 \\] 后')).toBe('- 项目 $$x=1$$ 后');
  });

  it('\\(…\\) → $…$', () => {
    expect(normalizeMathDelimiters('能量 \\(E=mc^2\\) 守恒')).toBe('能量 $E=mc^2$ 守恒');
  });

  it('display 内嵌 \\(…\\) 不被二次改写（否则变成 $$ a $b$ c $$）', () => {
    expect(normalizeMathDelimiters('\\[ a \\(b\\) c \\]')).toBe('$$\na \\(b\\) c\n$$');
    expect(normalizeMathDelimiters('见 \\[ a \\(b\\) c \\] 式')).toBe('见 $$a \\(b\\) c$$ 式');
  });

  it('围栏代码块与行内代码内不改写', () => {
    const src = '```\nre = /\\[x\\]/\n```\n\n行内 `\\(y\\)` 保留';
    expect(normalizeMathDelimiters(src)).toBe(src);
  });

  it('已有 $…$ / $$…$$ 内部不改写（\\\\[1em] 是换行间距）', () => {
    // 2026-09-16 起：闭合 `$$` 之后同行带正文属于形态 A（remark-math 会让块开到文末），
    // 单行内容收成行内 `$$…$$`；本用例守的是「公式体内的 \\[1em] 与 \(x\) 一个字节不动」。
    const src = '$$\na \\\\[1em] b\n$$ 与 $\\\\(x\\\\)$';
    expect(normalizeMathDelimiters(src)).toBe('$$a \\\\[1em] b$$ 与 $\\\\(x\\\\)$');
    // 围栏合规时逐字节不变
    const fenced = '$$\na \\\\[1em] b\n$$\n\n与 $\\\\(x\\\\)$';
    expect(normalizeMathDelimiters(fenced)).toBe(fenced);
  });

  it('裸 \\\\[x\\] 是 LaTeX 换行加普通括号，不改写', () => {
    const src = 'a \\\\[x\\] b';
    expect(normalizeMathDelimiters(src)).toBe(src);
  });

  it('未闭合的 \\[ / \\( 原样保留（流式半截内容）', () => {
    expect(normalizeMathDelimiters('正在推导 \\[ a^2 +')).toBe('正在推导 \\[ a^2 +');
    expect(normalizeMathDelimiters('正在推导 \\[ a \\(b\\) +')).toBe('正在推导 \\[ a \\(b\\) +');
  });

  // 缩进的独占行 \[…\]：判据「行首到 \[ 之间只有空白」把它算作独占成行，但输出若顶格
  // 就把列表/有序步骤这类靠缩进维持的容器块撕开——公式退回字面文本、后续正文被未闭合的
  // math 节点吞掉。归一产物现在会落进 vault 并 commit，是持久化内容损坏而非瞬时渲染问题。
  it('缩进的独占行 \\[…\\] 保留缩进（否则撕裂列表容器块）', () => {
    expect(normalizeMathDelimiters('1. 第一步\n\n   \\[ E=mc^2 \\]\n\n   第一步结束。\n')).toBe(
      '1. 第一步\n\n   $$\n   E=mc^2\n   $$\n\n   第一步结束。\n',
    );
  });

  it('缩进的多行 \\[…\\]：首行与闭合定界符补缩进，内部行原样（slice 已保留）', () => {
    const src = '1. 第一步\n\n   \\[\n   A=\\begin{bmatrix}\n   1 & 2\n   \\end{bmatrix}\n   \\]\n\n   完。\n';
    expect(normalizeMathDelimiters(src)).toBe(
      '1. 第一步\n\n   $$\n   A=\\begin{bmatrix}\n   1 & 2\n   \\end{bmatrix}\n   $$\n\n   完。\n',
    );
  });

  it('顶格的独占行仍然顶格（缩进为空串，行为逐字节不变）', () => {
    expect(normalizeMathDelimiters('前\n\n\\[\nA=1\n\\]\n\n后\n')).toBe(
      '前\n\n$$\nA=1\n$$\n\n后\n',
    );
  });

  it('Tab 缩进同样保留', () => {
    expect(normalizeMathDelimiters('1. 步\n\n\t\\[ x=1 \\]\n')).toBe(
      '1. 步\n\n\t$$\n\tx=1\n\t$$\n',
    );
  });

  // blockquote 前缀与列表缩进是同一件事：`\[` 那行的前缀会在后续每一行重复，
  // 必须逐行剥掉再重铺。原实现把 blockquote 判成「非独占行」丢给行内分支，内部行的
  // `> ` 被当成公式内容拼进 `$$…$$`——remark-math 的 flow math 把开栏 `$$` 同行的余文
  // 当 meta 丢弃、`>$$` 随即闭合，**公式内容整段消失**。真实事故见 spec 的 C9。
  it('引用块内的多行公式：逐行重铺 `> ` 前缀（否则公式内容整段消失）', () => {
    const src = '> [!note] 提示\n> \\[\n> x = 1\n> \\]\n> 收尾说明。\n';
    expect(normalizeMathDelimiters(src)).toBe(
      '> [!note] 提示\n> $$\n> x = 1\n> $$\n> 收尾说明。\n',
    );
  });

  it('引用块内的单行公式：与多行统一走块级（前缀一致才不会再分叉）', () => {
    expect(normalizeMathDelimiters('> 引言\n>\n> \\[ x=1 \\]\n')).toBe(
      '> 引言\n>\n> $$\n> x=1\n> $$\n',
    );
  });

  it('引用块内 `\\]` 之后本行还有正文 → 保持行内，不切断该行', () => {
    expect(normalizeMathDelimiters('> 见 \\[ x=1 \\] 式\n')).toBe('> 见 $$x=1$$ 式\n');
  });

  // 拒绝优于猜：铺错前缀会把公式内容吞掉，保持字面至少只是「丑」，而且 repair 脚本会报出来。
  it('多行 body 的前缀与 `\\[` 那行不一致 → 拒绝归一、原样保留并计入 skipped', () => {
    const src = '1. 第一步\n\n   \\[\nE = mc^2 \\\\\nF = ma\n   \\]\n\n   第一步结束。\n';
    const out = normalizeMathDelimitersWithStats(src);
    expect(out.text).toBe(src);
    expect(out.replacements).toBe(0);
    expect(out.skipped).toBe(1);
  });

  it('列表内的多行公式：内部行缩进一致时正常重铺', () => {
    const src = '1. 第一步\n\n   \\[\n   E = mc^2 \\\\\n   F = ma\n   \\]\n\n   完。\n';
    expect(normalizeMathDelimiters(src)).toBe(
      '1. 第一步\n\n   $$\n   E = mc^2 \\\\\n   F = ma\n   $$\n\n   完。\n',
    );
  });

  it('大量未闭合 \\[ 不退化为二次方回溯', () => {
    const src = '\\[ '.repeat(20000) + 'x'.repeat(20000);
    const t0 = performance.now();
    normalizeMathDelimiters(src);
    expect(performance.now() - t0).toBeLessThan(100);
  });
});

describe('renderMarkdown — LaTeX 定界符归一化', () => {
  it('多行 \\[…\\] 渲染为 katex-display', () => {
    const html = toHtml(
      renderMarkdown('前文\n\\[\nE=mc^2\n\\]\n后文', undefined, { math: true }),
    );
    expect(html).toContain('katex-display');
  });

  it('列表项内的 \\[…\\] 渲染为公式且列表不被撕裂', () => {
    const html = toHtml(
      renderMarkdown('- 项目 \\[ x=1 \\] 后\n- 第二项', undefined, { math: true }),
    );
    expect(html).toContain('katex');
    expect(html.match(/<ul/g)?.length).toBe(1);
  });

  // 上面那条走的是**行内**分支（`\[` 前有正文）。缩进的独占行走块级分支，是另一条路径——
  // 曾经顶格输出，把列表撕成「空 math + 顶层游离段落」，后续正文整段从页面上消失。
  // 判据必须看**公式内容**而不是节点计数。真实事故里 `> $$> x=1\n>$$` 产出的是一个
  // **空** math 节点：`.katex` 节点数 +1、`katex-error` 为 0、正文无 LaTeX 字面残留——
  // 三项「验收指标」全部通过，而公式内容一个字符都不剩。
  const texOf = (html: string) =>
    [...html.matchAll(/encoding="application\/x-tex">([^<]*)</g)].map((m) => m[1]);

  /**
   * 真实链路：落库侧归一 → 阅读页按 `selectionBlocks: true` 渲染**归一后的 vault 内容**
   * （阅读页自己不归一，见 spec C1）。所以这里必须先归一再渲染，而不是把 `\[` 直接喂给
   * 阅读页配置——后者测的是「没修之前」，永远是空。
   */
  const renderAsStored = (markdown: string) =>
    toHtml(
      renderMarkdown(normalizeMathDelimiters(markdown), undefined, {
        math: true,
        selectionBlocks: true,
      }),
    );

  it('真实回归：cramers-rule 修复前原文按阅读页配置渲染——5 个 h2、后文完整、≥5 display、空公式 0；唯一残留错误是形态 B 的 \\tag（spec 成功标准 2 / C4）', () => {
    const before = readFileSync(join(__dirname, 'fixtures/cramers-rule-before.md'), 'utf8');
    const html = renderAsStored(before);
    expect([...html.matchAll(/<h2[^>]*>/g)]).toHaveLength(5);
    expect(html).toContain('转而使用高斯消元及其变体');
    expect((html.match(/katex-display/g) ?? []).length).toBeGreaterThanOrEqual(5);
    // 形态 A 的三块 aligned 都渲染成了内容完整的 display 公式
    const tex = texOf(html);
    expect(tex.filter((t) => t.includes('\\begin{aligned}'))).toHaveLength(3);
    expect(tex.filter((t) => t.trim() === '')).toEqual([]);
    // 形态 B（单行 `$$…$$` 按行内渲染）本轮刻意不治：唯一残留的 katex-error 必须就是那条 `\tag`
    const errors = [...html.matchAll(/katex-error" title="([^"]*)"/g)].map((m) => m[1]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('\\tag works only in display equations');
  });

  it('引用块内的多行公式：渲染出的 KaTeX 必须带着公式内容，且 callout 结构完好', () => {
    const html = renderAsStored('> [!note] 提示\n> \\[\n> \\ker(A)=\\{0\\}\n> \\]\n> 收尾说明。\n');
    expect(texOf(html)).toEqual(['\\ker(A)=\\{0\\}']);
    expect(html).toContain('收尾说明。');
    expect(html).toContain('data-callout');
  });

  it('quiz callout 内的公式：题面公式与 `---` 分隔符都必须保住', () => {
    const html = renderAsStored('> [!quiz] ❓ 自测\n> 解下式：\n> \\[\n> Ax=b\n> \\]\n>\n> ---\n>\n> 答案。\n');
    expect(texOf(html)).toEqual(['Ax=b']);
    expect(html).toContain('data-quiz-answer');
  });

  it('缩进的独占行 \\[…\\] 渲染为块级公式，列表容器与后续正文都完好', () => {
    const html = toHtml(
      renderMarkdown(
        '1. 第一步\n\n   \\[ E=mc^2 \\]\n\n   第一步结束。\n',
        undefined,
        { math: true },
      ),
    );
    expect(html).toContain('katex-display');
    expect(html).toContain('第一步结束。');
    // 公式与后续正文都必须还在同一个 <li> 里
    const li = html.match(/<li>[\s\S]*?<\/li>/)?.[0] ?? '';
    expect(li).toContain('katex-display');
    expect(li).toContain('第一步结束。');
  });

  it('\\(…\\) 渲染为行内 KaTeX', () => {
    const html = toHtml(renderMarkdown('能量 \\(E=mc^2\\) 守恒', undefined, { math: true }));
    expect(html).toContain('katex');
    expect(html).not.toContain('katex-display');
    expect(html).not.toContain('\\(');
  });

  it('display 内嵌 \\(…\\)：数学模式内的 \\( 本就非法，不崩溃且原文保留供读者辨认', () => {
    const html = toHtml(renderMarkdown('\\[ a \\(b\\) c \\]', undefined, { math: true }));
    expect(html).toContain('katex');
    expect(html).toContain('a \\(b\\) c');
    expect(html).not.toContain('$b$');
  });

  it('代码内的 \\[ \\( 不被改写', () => {
    const src = '```\nre = /\\[x\\]/\n```\n\n行内 `\\(y\\)` 保留';
    const html = toHtml(renderMarkdown(src, undefined, { math: true }));
    expect(html).not.toContain('katex');
    expect(html).toContain('\\[x\\]');
    expect(html).toContain('\\(y\\)');
  });

  it('math 关闭时不做归一化', () => {
    const html = toHtml(renderMarkdown('\\(E=mc^2\\)'));
    expect(html).not.toContain('katex');
    expect(html).not.toContain('$');
  });

  it('selectionBlocks 开启时不归一化：块级 offset 必须与原文一致', () => {
    const src = '首段 \\[ a \\] 尾。\n\n第二段选中我。';
    const html = toHtml(
      renderMarkdown(src, undefined, { math: true, selectionBlocks: true }),
    );
    const start = src.indexOf('第二段');
    expect(html).toContain(`data-md-block-start="${start}"`);
    expect(html).toContain(`data-md-block-end="${src.length}"`);
    expect(html).not.toContain('katex');
  });
});

it.each(['\n', '\r\n', '\r'])('写入后阅读能看到准确的负数、百分号与后文 %j', eol => {
  for (const [intro, prefix] of [['说明', ''], ['- 一项', '  '], ['> 引用', '> ']]) {
    const raw = [intro, '', prefix + '\\[', prefix + '-1.5\\%', prefix + '\\]', '', '结论相同。'].join(eol);
    const stored = normalizeMathDelimiters(raw);
    const html = toHtml(renderMarkdown(stored, undefined, { math: true, selectionBlocks: true }));
    expect(html).toContain('katex-display');
    expect(html).toMatch(/<annotation encoding="application\/x-tex">-1\.5\\%\s*<\/annotation>/);
    expect(html).toContain('结论相同。');
    expect(html).not.toContain('katex-error');
  }
});

it('来源预览不按 Wiki 页头处理，开篇分隔线之间的原生公式保留反斜线', () => {
  const raw = '---\r\n见 \\(x\\)\r\n---\r\n下文';
  const html = toHtml(renderMarkdown(raw, undefined, { sourceReader: true }));
  expect(html).toContain('\\(x\\)');
  expect(html).toContain('下文');
});

it.each(['\r', '\n', '\r\n'])('按落库正文渲染含闭栏的注释和列表公式 %j', nl => {
  for (const [open, close] of [['$$', '$$'], ['\\[', '\\]']]) {
    const raw = [open, 'z=42 % ' + close, '-15', close, '', '- $$-1.5\\%', '  $$', '', '后文'].join(nl);
    const html = toHtml(renderMarkdown(normalizeMathDelimiters(raw), undefined, { math: true, selectionBlocks: true }));
    const tex = [...html.matchAll(/encoding="application\/x-tex">([^<]*)</g)].map(m => m[1].replace(/\r\n?/g, '\n'));
    expect(tex).toEqual(['z=42 % ' + close + '\n-15', '-1.5\\%']);
    expect(html).not.toContain('katex-error');
    expect(html).toContain('后文');
  }
});


it.each(['\r', '\n', '\r\n'])('公式注释在实际行末结束，渲染数学节点而非只保留 TeX 注解 %j', nl => {
  const src = ['$$', 'z=42 % 示例($$)', '% 1999', '-15', '$$', '', '后文。'].join(nl);
  const html = toHtml(renderMarkdown(src, undefined, { math: true, selectionBlocks: true }));
  expect(html).toContain('<mo>−</mo><mn>15</mn>');
  expect(html).not.toContain('<mn>1999</mn>');
  expect(html).toContain('data-md-block-start="' + src.indexOf('后文。') + '"');
  expect(html).not.toContain('katex-error');
});


it.each(['\r', '\n', '\r\n'])('段落里的序号保留数学节点与独立后文 %j', nl => {
  for (const mark of ['2. ', '0) ', '12) ']) {
    const text = ['前文', mark + '$$x=42', ' '.repeat(mark.length) + '-15$$', '', '后文。'].join(nl);
    const html = toHtml(renderMarkdown(normalizeMathDelimiters(text), undefined, { math: true, selectionBlocks: true }));
    expect(html).toContain('<mo>−</mo><mn>15</mn>');
    expect(html).not.toContain('katex-display');
    expect(html).toContain('data-md-block-start="' + text.indexOf('后文。') + '"');
    expect(html).not.toContain('katex-error');
  }
});

it.each(['\n', '\r\n', '\r'])('Unicode 分隔符紧贴美元围栏时计算项和后文都可读 %j', nl => {
  for (const sep of ['\u2028', '\u2029']) {
    for (const rows of [
      ['$$' + sep + 'x=42', '-15', '$$'],
      ['$$', 'x=42', '-15' + sep + '$$'],
      ['$$', 'x=42', '-15 % 注释' + sep + '$$'],
      ['$$', 'x=42', '-15 % 注释' + sep + '$$', '-16', '$$'],
    ]) {
      const text = normalizeMathDelimiters([...rows, '', '后文。'].join(nl));
      const html = toHtml(renderMarkdown(text, undefined, { math: true, selectionBlocks: true }));
      expect(html).toContain('<mn>42</mn>');
      expect(html).toContain('<mo>−</mo><mn>15</mn>');
      if (rows.includes('-16')) expect(html).toContain('<mo>−</mo><mn>16</mn>');
      expect(html).not.toContain('katex-error');
      expect(html).toContain('data-md-block-start="' + text.indexOf('后文。') + '"');
    }
  }
});
