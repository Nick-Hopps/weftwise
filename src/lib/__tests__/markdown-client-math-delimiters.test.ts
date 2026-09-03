import { describe, it, expect, vi } from 'vitest';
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
    const src = '$$\na \\\\[1em] b\n$$ 与 $\\\\(x\\\\)$';
    expect(normalizeMathDelimiters(src)).toBe(src);
  });

  it('裸 \\\\[x\\] 是 LaTeX 换行加普通括号，不改写', () => {
    const src = 'a \\\\[x\\] b';
    expect(normalizeMathDelimiters(src)).toBe(src);
  });

  it('未闭合的 \\[ / \\( 原样保留（流式半截内容）', () => {
    expect(normalizeMathDelimiters('正在推导 \\[ a^2 +')).toBe('正在推导 \\[ a^2 +');
    expect(normalizeMathDelimiters('正在推导 \\[ a \\(b\\) +')).toBe('正在推导 \\[ a \\(b\\) +');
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
