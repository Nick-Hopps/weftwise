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

    // 资产图按像素的一半显示：示意图入库时已缩到小像素，靠这条才显示得小。
    // 只给 2x 候选、不给 src：src 算一个 1x 候选，普通屏幕会选它，图又变回整像素宽（预览实测 640 而非 320）
    expect(html).toMatch(/<img (?=[^>]*alt="示意图")(?=[^>]*srcSet="\/api\/assets\/general\/example\.png 2x")[^>]*>/);
    expect(html).not.toMatch(/<img\b[^>]*\ssrc=/);
    expect(html).toContain('[&_img]:mx-auto');
    expect(html).toContain('[&_img]:h-auto');
    expect(html).toContain('[&_img]:w-auto');
    expect(html).toContain('[&_img]:max-w-full');
    expect(html).toContain('[&_img]:max-h-[min(24rem,60vh)]');
    expect(html).toContain('[&_img]:object-contain');
  });

  it('站外图片不加 2x 声明，按原像素显示', () => {
    const html = renderToStaticMarkup(React.createElement(PageRenderer, {
      content: '![外链](https://example.com/a.png)',
      slug: 'example',
    }));
    expect(html).toContain('src="https://example.com/a.png"');
    expect(html).not.toContain('srcSet');
  });

  it('地址里有空白或首尾逗号的资产图退回普通 src：srcset 会把它拆成错误的候选', () => {
    const html = renderToStaticMarkup(React.createElement(PageRenderer, {
      content: '![坏地址](/api/assets/general/x.webp,)',
      slug: 'example',
    }));
    expect(html).toContain('src="/api/assets/general/x.webp,"');
    expect(html).not.toContain('srcSet');
  });

  it('未并入的卡片例图地址（/api/card-assets/）不加 2x', () => {
    const html = renderToStaticMarkup(React.createElement(PageRenderer, {
      content: '![卡片](/api/card-assets/abc)',
      slug: 'example',
    }));
    expect(html).toContain('src="/api/card-assets/abc"');
    expect(html).not.toContain('srcSet');
  });

  it('使用全局正文字号与行距变量', () => {
    const html = renderToStaticMarkup(React.createElement(PageRenderer, {
      content: '正文',
      slug: 'example',
    }));

    expect(html).toContain('text-[length:var(--wiki-body-font-size)]');
    expect(html).toContain('leading-[var(--wiki-line-height)]');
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
