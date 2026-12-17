import { expect, it, vi } from 'vitest';
import { readingFooter } from '../footer';
import { readingConnections } from '../connections';

const subject = { id: 'first', slug: 'study', name: 'Study' };
const other = { id: 'second', slug: 'math', name: 'Math' };
const page = (slug: string, subjectId = subject.id) => ({
  subjectId,
  slug,
  title: 'Page ' + slug,
  summary: 'About ' + slug,
  tags: slug === 'hidden' ? ['meta'] : [],
});
const pages = ['before', 'a', 'b', 'c', 'd', 'e', 'f', 'hidden', 'log'].map((s) => page(s));
const input = (order: string[]) => ({
  subject,
  slug: 'a',
  pages,
  links: readingConnections({
    pages,
    body: '> [!background] 应用\n> [[c]]\n\n> [!background] 应用\n> [[b]]',
    order,
    subjectSlug: subject.slug,
    slug: 'a',
    titleToSlug: new Map(),
  }),
  outgoing: [
    page('a'),
    page('hidden'),
    page('log'),
    page('before'),
    page('b'),
    page('c'),
    page('d'),
    page('d'),
    page('deleted', 'missing'),
  ],
  backlinks: [page('d'), page('a', 'second'), page('e'), page('f')],
  subjectById: (id: string) => (id === other.id ? other : null),
  readBody: vi.fn(() => 'word '.repeat(266)),
});

it('路线相邻优先于普通关联，正文估时只读下一篇，跨主题按复合身份去重，上限三篇', () => {
  const data = input(['before', 'a', 'missing', 'hidden', 'a', 'b', 'c']);
  const result = readingFooter(data);
  expect(result.previous).toEqual({ slug: 'before', title: 'Page before' });
  expect(result.next).toEqual({ slug: 'b', title: 'Page b', summary: 'About b', minutes: 2 });
  expect(data.readBody).toHaveBeenCalledTimes(1);
  expect(data.readBody).toHaveBeenCalledWith('b');
  expect(result.related.map((x) => [x.subjectSlug, x.slug, x.kind])).toEqual([
    ['study', 'c', 'application'],
    ['study', 'd', 'outgoing'],
    ['math', 'a', 'incoming'],
  ]);
  expect(result.related[2]).toMatchObject({ subjectName: 'Math', summary: 'About a' });
});
it('缺失顺序时不按标题补造建议；路线末尾只有上一篇，不读取无关正文', () => {
  const data = input([]);
  expect(readingFooter(data)).toMatchObject({ related: expect.any(Array) });
  expect(readingFooter(data).next).toBeUndefined();
  expect(readingFooter(data).previous).toBeUndefined();
  expect(data.readBody).not.toHaveBeenCalled();
  const last = readingFooter(input(['e', 'a']));
  expect(last.previous?.slug).toBe('e');
  expect(last.next).toBeUndefined();
});
it('缺文件和空正文不捏造时长，反向引用不重复头部已展示的关系', () => {
  const data = input(['a', 'b']);
  expect(readingFooter({ ...data, readBody: () => '' }).next?.minutes).toBeUndefined();
  expect(readingFooter({ ...data, readBody: () => null }).next).toBeUndefined();
  const result = readingFooter({
    ...data,
    links: { prerequisites: [page('d')], background: [page('e')], applications: [] },
    outgoing: [],
  });
  expect(result.related.map((item) => item.slug)).toEqual(['a', 'f']);
});
