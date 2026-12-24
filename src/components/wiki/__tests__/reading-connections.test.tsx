// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReadingFooter } from '../reading-footer';
import { ReadingConnections } from '../reading-connections';

const item = { slug: 'two', title: '下一页' };
const empty = { prerequisites: [], applications: [], background: [] };

describe('阅读内导航', () => {
  it('没有关系不留空标题', () => {
    expect(renderToStaticMarkup(<ReadingConnections links={empty} subjectSlug="test" />)).toBe('');
  });
  it('开头和文末互不重复，链接显式携带当前主题', () => {
    const links = { ...empty, prerequisites: [{ slug: 'one', title: '起点' }], next: item };
    const html = (position: 'before' | 'after') =>
      renderToStaticMarkup(
        position === 'before' ? (
          <ReadingConnections links={links} subjectSlug="math" />
        ) : (
          <ReadingFooter
            data={{ next: { ...item, summary: 'Example', minutes: 2 }, related: [] }}
            subjectSlug="math"
          />
        ),
      );
    expect(html('before')).toContain('/wiki/one?s=math');
    expect(html('before')).not.toContain('下一页');
    expect(html('after')).toContain('/wiki/two?s=math');
    expect(html('after')).not.toContain('起点');
  });
  it('先修与背景以纸片便签呈现，链接和主题参数保持不变', () => {
    const links = {
      ...empty,
      prerequisites: [{ slug: 'one', title: '起点' }],
      background: [{ slug: 'zero', title: '背景' }],
    };
    const html = renderToStaticMarkup(<ReadingConnections links={links} subjectSlug="math" />);
    expect(html).toContain('class="paper-notes"');
    expect(html.match(/class="paper-note"/g)).toHaveLength(2);
    expect(html.match(/aria-label="(?:Prerequisites|Related background)"/g)).toHaveLength(2);
    expect(html).toContain('class="focus-ring"');
    expect(html).not.toContain('border-l-2');
    expect(html).toContain('href="/wiki/one?s=math"');
    expect(html).toContain('href="/wiki/zero?s=math"');
  });
});

it('文末提供真实摘要、估时、上一页和探索入口，跨主题显示主题名，普通跳转不请求续读', () => {
  const html = renderToStaticMarkup(
    <ReadingFooter
      subjectSlug="math"
      data={{
        next: { ...item, summary: 'Example', minutes: 3 },
        previous: { slug: 'prior', title: 'Prior' },
        related: [
          {
            slug: 'another',
            title: 'Other',
            summary: 'A link',
            subjectSlug: 'physics',
            subjectName: 'Physics',
            kind: 'incoming',
          },
        ],
      }}
    />,
  );
  expect(html).toContain('Example');
  expect(html).toContain('About 3 min');
  expect(html).toContain('Physics');
  expect(html).toContain('A link');
  expect(html).toContain('/wiki/prior?s=math');
  expect(html).toContain('/wiki/another?s=physics');
  expect(html).toContain('href="/?s=math"');
  expect(html).not.toContain('resume=');
});
