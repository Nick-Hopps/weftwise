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

describe('别名内含行内结构的 wikilink', () => {
  it('别名含行内公式时成链，公式在链接内渲染成 KaTeX', () => {
    const html = toHtml(
      renderMarkdown(
        '求解 [[linear-equation-systems|形如 $A\\mathbf{x}=\\mathbf{b}$ 的方程组]] 是核心。',
        undefined,
        { math: true },
      ),
    );
    expect(html).not.toContain('[[');
    expect(html).not.toContain(']]');
    expect(html).toContain('href="/wiki/linear-equation-systems"');
    // 公式必须落在链接**内部**
    const anchor = /<a [^>]*href="\/wiki\/linear-equation-systems"[^>]*>([\s\S]*?)<\/a>/.exec(html);
    expect(anchor).not.toBeNull();
    expect(anchor![1]).toContain('katex');
    expect(anchor![1]).toContain('形如');
    expect(anchor![1]).toContain('的方程组');
  });

  it('别名含粗体时成链，粗体在链接内保留', () => {
    const html = toHtml(
      renderMarkdown('见 [[matrix|**可逆**矩阵]] 一页', undefined, { math: true }),
    );
    expect(html).not.toContain('[[');
    const anchor = /<a [^>]*href="\/wiki\/matrix"[^>]*>([\s\S]*?)<\/a>/.exec(html);
    expect(anchor).not.toBeNull();
    expect(anchor![1]).toContain('<strong>可逆</strong>');
  });

  it('别名含行内代码时成链，代码在链接内保留', () => {
    const html = toHtml(
      renderMarkdown('见 [[matrix|`det(A)` 的含义]] 一页', undefined, { math: true }),
    );
    expect(html).not.toContain('[[');
    const anchor = /<a [^>]*href="\/wiki\/matrix"[^>]*>([\s\S]*?)<\/a>/.exec(html);
    expect(anchor).not.toBeNull();
    expect(anchor![1]).toContain('<code>det(A)</code>');
  });

  it('现场原文：linear-algebra-overview.md:15 那句', () => {
    const html = toHtml(
      renderMarkdown(
        '线性代数是研究向量的数学分支。[[linear-equation-systems|它的核心问题看似简单——如何求解形如 $A\\mathbf{x}=\\mathbf{b}$ 的线性方程组——但由此发展出的向量、矩阵、行列式、特征值等工具]]，构成了最常用的数学语言之一。',
        undefined,
        { math: true },
      ),
    );
    expect(html).not.toContain('[[');
    expect(html).not.toContain(']]');
    expect(html).toContain('href="/wiki/linear-equation-systems"');
  });

  describe('不成链的边界 —— 不为畸形写法造语义', () => {
    it('未闭合的 [[ 原样保留，不吞后文', () => {
      const html = toHtml(
        renderMarkdown('见 [[matrix|含 $x$ 的别名 后面还有正文', undefined, { math: true }),
      );
      expect(html).not.toContain('data-wiki-link');
      expect(html).toContain('[[matrix|含');
      expect(html).toContain('后面还有正文');
    });

    it('[[ 与 ]] 分处两段时不成链', () => {
      const html = toHtml(
        renderMarkdown('第一段 [[matrix|含 $x$\n\n第二段 的别名]] 收尾', undefined, {
          math: true,
        }),
      );
      expect(html).not.toContain('data-wiki-link');
    });

    it('target 段本身被切碎时不成链', () => {
      const html = toHtml(
        renderMarkdown('见 [[**matrix**|矩阵]] 一页', undefined, { math: true }),
      );
      expect(html).not.toContain('data-wiki-link');
    });

    it('target 解析为空时保留原文，不再静默吞掉整个 token', () => {
      // 行为变化：改动前正则消费掉 token 却不产出节点，`[[|矩阵]]` 从正文里凭空消失。
      // 现在不成链的一律原样留着——用户写错了要看得见。
      const html = toHtml(renderMarkdown('见 [[|矩阵]] 一页', undefined, { math: true }));
      expect(html).not.toContain('data-wiki-link');
      expect(html).toContain('[[|矩阵]]');
    });
  });
});
