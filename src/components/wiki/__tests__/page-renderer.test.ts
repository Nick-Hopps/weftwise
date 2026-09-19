import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

Object.assign(globalThis, { React });

vi.mock('@/components/wiki/wiki-link', () => ({
  default: ({ href, children }: { href?: string; children?: React.ReactNode }) =>
    React.createElement('a', { href }, children),
}));

vi.mock('../frontmatter-display', () => ({
  default: () => React.createElement('header'),
}));

import PageRenderer from '../page-renderer';

describe('PageRenderer 正文图片排版', () => {
  it('保持原比例并在正文内居中限制最大宽高', () => {
    const html = renderToStaticMarkup(React.createElement(PageRenderer, {
      content: '![示意图](/api/assets/general/example.png)',
      slug: 'example',
    })).replaceAll('&amp;', '&');

    expect(html).toContain('<img src="/api/assets/general/example.png" alt="示意图"');
    expect(html).toContain('[&_img]:mx-auto');
    expect(html).toContain('[&_img]:h-auto');
    expect(html).toContain('[&_img]:w-auto');
    expect(html).toContain('[&_img]:max-w-full');
    expect(html).toContain('[&_img]:max-h-[min(32rem,70vh)]');
    expect(html).toContain('[&_img]:object-contain');
  });

  it('使用全局正文字号变量并保持当前 16/28 的相对行高', () => {
    const html = renderToStaticMarkup(React.createElement(PageRenderer, {
      content: '正文',
      slug: 'example',
    }));

    expect(html).toContain('text-[length:var(--wiki-body-font-size)]');
    expect(html).toContain('leading-[1.75]');
    expect(html).not.toContain('text-[16px] leading-7');
  });

  it('callout 内嵌套的代码块也能横向滚动，长词允许折行，不撑宽页面', () => {
    const html = renderToStaticMarkup(React.createElement(PageRenderer, {
      content: '> [!diagram]\n> 图示\n>\n> ```\n> ' + '─'.repeat(120) + '\n> ```',
      slug: 'example',
    })).replaceAll('&amp;', '&');

    // ASCII 图落在 .callout > pre，不是正文的直接子元素，`[&>pre]` 命中不到它
    expect(html).toMatch(/<div class="callout callout-diagram"[^>]*>(?:(?!<\/div>)[\s\S])*<pre>/);
    expect(html).toContain('[&_pre]:overflow-x-auto');
    expect(html).toContain('break-words');
  });
});
