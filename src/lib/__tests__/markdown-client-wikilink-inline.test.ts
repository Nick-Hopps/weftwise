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

import { renderMarkdown } from '../markdown-client';

const toHtml = (el: ReactElement) => renderToStaticMarkup(el);

function quizId(html: string): string | null {
  return /data-quiz-id="([^"]+)"/.exec(html)?.[1] ?? null;
}

/**
 * 题面含 wikilink 的 quiz。`data-quiz-id` 是 quiz 的跨会话身份，`page_evidence`
 * 按它归档「他答对过」；hash 一变，存量证据全部失配。
 */
const QUIZ_WITH_LINK = [
  '> [!quiz] ❓ 自测',
  '> [[linear-equation-systems|线性方程组]]的解集何时为空？',
  '>',
  '> ---',
  '>',
  '> 系数矩阵与增广矩阵的秩不等时。',
].join('\n');

describe('现状锚定 —— 改动不得打破的既有行为', () => {
  it('题面含 wikilink 时 data-quiz-id 的字面值不变', () => {
    expect(quizId(toHtml(renderMarkdown(QUIZ_WITH_LINK)))).toBe('8b692b46');
  });

  it('wikilink 的显示文本不计入 quiz hash', () => {
    // hash 只由链接**之外**的题面文本决定（`collectPlainText` 收不到 wikiLink 的子节点）。
    // 这条断言比上面的字面值更能说明意图：链接文本一旦计入，存量 quiz 身份集体漂移，
    // 用户答对过的记录（page_evidence 按 quizId 归档）全部失配。
    const withoutLinkText = QUIZ_WITH_LINK.replace(
      '[[linear-equation-systems|线性方程组]]',
      '',
    );
    expect(quizId(toHtml(renderMarkdown(QUIZ_WITH_LINK)))).toBe(
      quizId(toHtml(renderMarkdown(withoutLinkText))),
    );
  });

  it('公式内部的 [[ 不成链', () => {
    const html = toHtml(renderMarkdown('设 $[[a]]$ 为集合', undefined, { math: true }));
    expect(html).not.toContain('data-wiki-link');
    expect(html).toContain('katex');
  });

  it('无别名 [[page]] 正常成链', () => {
    const html = toHtml(renderMarkdown('见 [[matrix]] 一页', undefined, { math: true }));
    expect(html).toContain('href="/wiki/matrix"');
    expect(html).toContain('>matrix</a>');
  });

  it('纯文本别名 [[page|别名]] 正常成链', () => {
    const html = toHtml(renderMarkdown('见 [[matrix|矩阵]] 一页', undefined, { math: true }));
    expect(html).toContain('href="/wiki/matrix"');
    expect(html).toContain('>矩阵</a>');
  });

  it('跨主题 [[subject:page|别名]] 正常成链', () => {
    const html = toHtml(
      renderMarkdown('见 [[calculus:limit|极限]] 一页', undefined, { math: true }),
    );
    expect(html).toContain('href="/wiki/limit?s=calculus"');
    expect(html).toContain('>极限</a>');
  });
});
