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
import { extractWikiLinks } from '@/server/wiki/wikilinks';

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
    const idWithout = quizId(toHtml(renderMarkdown(withoutLinkText)));
    // 先证明对照组真的渲染出了 quiz：`quizId` 匹配不到时返回 null，
    // 少了这行，quiz 切分一旦失效两边都是 null，这条断言会静默变成永真。
    expect(idWithout).not.toBeNull();
    expect(quizId(toHtml(renderMarkdown(QUIZ_WITH_LINK)))).toBe(idWithout);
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

/**
 * 真正要防的风险是**单向**的：渲染侧成的链，提取侧必须都认。
 *
 * 链接图（lint 的 broken-link、backlinks）只按提取侧 `extractWikiLinks` 建。渲染侧一旦
 * 更宽松，页面上就会出现图里不存在的可点链接——目标不存在也永远不会被健康检查发现。
 * 反方向（提取侧认、渲染侧不认）不要求相等：`[[**matrix**|矩阵]]` 这类 target 被切碎的
 * 写法提取侧认而渲染侧不认，那是改动前就有的偏差，且方向安全（页面照显原文）。
 */
describe('渲染侧成的链必须是提取侧的子集', () => {
  const CASES: Array<[string, string]> = [
    ['别名含 markdown 链接', '见 [[page|参见 [论文](https://example.com) 的推导]] 收尾'],
    ['别名含图片', '见 [[page|见 ![alt](x.png) 图]] 收尾'],
    ['别名含单个 ]', '见 [[page|见 [附录]]] 一句'],
    ['token 内单个 ]', '见 [[a]b]] 一句'],
    ['未闭合吞后续链接', '见 [[a|含 $x$ 未闭合 然后 [[b]] 收尾'],
    ['target 被切碎', '见 [[**matrix**|矩阵]] 一页'],
    ['别名含方括号数组', '见 [[matrix|向量 [a,b] 的范数]] 一页'],
    ['别名含公式（设计目标）', '见 [[matrix|含 $A=B$ 的别名]] 一页'],
    ['别名含粗体（设计目标）', '见 [[matrix|**可逆**矩阵]] 一页'],
    ['正常链接', '见 [[matrix|矩阵]] 与 [[calculus:limit]] 两页'],
  ];

  for (const [name, src] of CASES) {
    it(name, () => {
      const html = toHtml(renderMarkdown(src, undefined, { math: true }));
      const rendered = [...html.matchAll(/href="\/wiki\/([^"?]+)/g)].map((m) => m[1]);
      const extracted = new Set(
        extractWikiLinks(src, { currentSubjectSlug: 'x' }).map((l) => l.target),
      );
      const strays = rendered.filter((slug) => !extracted.has(slug));
      expect(strays).toEqual([]);
    });
  }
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

  describe('一行多条链接 —— 扫描游标的推进', () => {
    const hrefs = (html: string): string[] =>
      [...html.matchAll(/href="(\/wiki\/[^"]+)"/g)].map((m) => m[1]);

    it('同一行两条普通链接', () => {
      const html = toHtml(
        renderMarkdown('见 [[a]] 与 [[b|别名]] 收尾', undefined, { math: true }),
      );
      expect(hrefs(html)).toEqual(['/wiki/a', '/wiki/b']);
      expect(html).not.toContain('[[');
    });

    it('两条链接紧挨着', () => {
      const html = toHtml(renderMarkdown('[[a]][[b]]', undefined, { math: true }));
      expect(hrefs(html)).toEqual(['/wiki/a', '/wiki/b']);
    });

    it('跨节点链接之后紧跟一条普通链接（endIndex 跳转与 rest 承接）', () => {
      const html = toHtml(
        renderMarkdown('[[a|含 $x$ 的]] 然后 [[b]] 收尾', undefined, { math: true }),
      );
      expect(hrefs(html)).toEqual(['/wiki/a', '/wiki/b']);
      expect(html).not.toContain('[[');
      expect(html).toContain('收尾');
    });

    it('别名里的 | 归别名所有（与提取侧 splitOnFirst 一致）', () => {
      const html = toHtml(renderMarkdown('见 [[a|b|c]] 收尾', undefined, { math: true }));
      const anchor = /<a [^>]*href="\/wiki\/a"[^>]*>([\s\S]*?)<\/a>/.exec(html);
      expect(anchor).not.toBeNull();
      expect(anchor![1]).toBe('b|c');
      expect(extractWikiLinks('见 [[a|b|c]] 收尾', { currentSubjectSlug: 'x' })[0].alias)
        .toBe('b|c');
    });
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

    it('token 内出现裸方括号时不成链（对齐提取侧正则）', () => {
      const html = toHtml(renderMarkdown('见 [[a]b]] 一句', undefined, { math: true }));
      expect(html).not.toContain('data-wiki-link');
      expect(html).not.toContain('/wiki/ab');
    });

    it('别名里含裸方括号时不成链', () => {
      const html = toHtml(
        renderMarkdown('见 [[matrix|向量 [a,b] 的范数]] 一页', undefined, { math: true }),
      );
      expect(html).not.toContain('href="/wiki/matrix"');
    });

    it('target 段含 [[ 时从第二个 [[ 重扫成链', () => {
      // 不成链不等于放弃后面的字：吐回 `[[` 后从其后继续扫，第二个 `[[` 照常起链。
      const html = toHtml(
        renderMarkdown('见 [[a[[b|含 $x$ 的别名]] 收尾', undefined, { math: true }),
      );
      expect(html).toContain('href="/wiki/b"');
      expect(html).not.toContain('href="/wiki/a"');
    });

    it('target 段含裸方括号时不成链（跨节点路径的守卫）', () => {
      // 刻意让别名跨节点（`$x$` 切开 text），才能走到跨节点分支的 targetPart 检查；
      // `[[**matrix**|矩阵]]` 走不到那里——它在 pipeIdx === -1 就返回了。
      const html = toHtml(
        renderMarkdown('见 [[a[b|含 $x$ 的别名]] 收尾', undefined, { math: true }),
      );
      expect(html).not.toContain('data-wiki-link');
      expect(html).not.toContain('/wiki/ab');
    });

    it('未闭合的 [[ 不吞掉它后面那条合法链接', () => {
      const html = toHtml(
        renderMarkdown('见 [[a|含 $x$ 未闭合 然后 [[b]] 收尾', undefined, { math: true }),
      );
      expect(html).not.toContain('href="/wiki/a"');
      expect(html).toContain('href="/wiki/b"');
    });

    it('别名含 markdown 链接时不成链，不渲染出嵌套的 <a>', () => {
      const html = toHtml(
        renderMarkdown(
          '见 [[page|参见 [论文](https://example.com) 的推导]] 收尾',
          undefined,
          { math: true },
        ),
      );
      expect(html).not.toContain('href="/wiki/page"');
      // 外链本身照常渲染，只是不再被裹进 wikilink
      expect(html).toContain('href="https://example.com"');
    });

    it('别名含图片时不成链', () => {
      const html = toHtml(
        renderMarkdown('见 [[page|见 ![alt](x.png) 图]] 收尾', undefined, { math: true }),
      );
      expect(html).not.toContain('href="/wiki/page"');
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

describe('阅读页的隐式内链标题', () => {
  const slugTitles = { 'masking-rule': '掩码策略', 'nested/name': '嵌套条目', 'a-b': '目录标题', other: '不相关' };
  it('仅替换本主题未起别名的真实 slug，链接、题目身份和源码锚点不变', () => {
    const body = [
      '## 读 [[masking-rule]]',
      '参见 [[masking-rule#section]]、[[nested/name]]、[[missing]]。',
      '[[masking-rule|masking-rule]] 和 [[masking-rule|**原称**]]。',
      '[[elsewhere:masking-rule]] 与 [[A B]]，以及 `[[masking-rule]]`。',
      QUIZ_WITH_LINK.replace('linear-equation-systems|线性方程组', 'masking-rule'),
    ].join('\n\n');
    const options = { headingAnchors: true, math: true, selectionBlocks: true };
    const render = (titles?: Record<string, string>) => toHtml(renderMarkdown(body, undefined, { ...options, slugTitles: titles }));
    const before = render(), after = render(slugTitles);
    expect(after.match(/>掩码策略</g)).toHaveLength(3);
    expect(after).toContain('>嵌套条目<');
    expect(after).toContain('>masking-rule</a>');
    expect(after).toContain('<strong>原称</strong>');
    expect(after).toContain('>A B</a>');
    expect(after).toContain('>missing</a>');
    expect(after).toContain('[[masking-rule]]');
    expect(after).not.toContain('目录标题');
    expect(after).toMatch(/href="[^"]*elsewhere[^"]*">masking-rule<\/a>/);
    expect(quizId(before)).toBeTruthy();
    const stable = (html: string) => html.match(/(?:href|id|data-quiz-id|data-question-fingerprint|data-md-block-(?:start|end))="[^"]+"/g);
    expect(stable(after)).toEqual(stable(before));
    expect(before).not.toContain('掩码策略');
  });

  it('标题只作文本，不执行 HTML、公式与链接。对象原型键不能充当标题或地址', () => {
    const html = toHtml(renderMarkdown('[[word]] [[constructor]]', {}, {
      slugTitles: { word: '<img src="x"> $x$ [[other]]' }, math: true,
    }));
    expect(html).toContain('&lt;img');
    expect(html).not.toMatch(/<img|class="katex"|function Object/);
    expect(html).toContain('href="/wiki/constructor"');
    expect(html.match(/<a /g)).toHaveLength(2);
  });
});
