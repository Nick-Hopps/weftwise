// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReadingConnections } from '../reading-connections';

const item = { slug: 'two', title: '下一页' };
const empty = { prerequisites: [], applications: [], background: [] };

describe('阅读内导航', () => {
  it('没有关系不留空标题', () => {
    expect(renderToStaticMarkup(<ReadingConnections position="before" links={empty} subjectSlug="test" />)).toBe('');
  });
  it('开头和文末互不重复，链接显式携带当前主题', () => {
    const links = { ...empty, prerequisites: [{ slug: 'one', title: '起点' }], next: item };
    const html = (position: 'before' | 'after') => renderToStaticMarkup(
      <ReadingConnections position={position} links={links} subjectSlug="math" />,
    );
    expect(html('before')).toContain('/wiki/one?s=math');
    expect(html('before')).not.toContain('下一页');
    expect(html('after')).toContain('/wiki/two?s=math');
    expect(html('after')).not.toContain('起点');
  });
});
