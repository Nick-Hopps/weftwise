import { describe, expect, it } from 'vitest';
import { sortByReadingPath } from '../sort';

const pages = [
  { slug: 'c', title: '丙' },
  { slug: 'a', title: '甲' },
  { slug: 'b', title: '乙' },
  { slug: 'd', title: 'Delta' },
];

describe('sortByReadingPath', () => {
  it('按清单排序', () => {
    const out = sortByReadingPath(pages, ['b', 'c', 'a', 'd']).map((p) => p.slug);
    expect(out).toEqual(['b', 'c', 'a', 'd']);
  });

  it('不在清单的页按标题追加末尾，失效 slug 忽略', () => {
    const out = sortByReadingPath(pages, ['gone', 'c', 'a']).map((p) => p.slug);
    expect(out.slice(0, 2)).toEqual(['c', 'a']);
    expect(new Set(out.slice(2))).toEqual(new Set(['b', 'd']));
    const tail = pages.filter((p) => p.slug === 'b' || p.slug === 'd');
    const expectedTail = [...tail].sort((x, y) => x.title.localeCompare(y.title)).map((p) => p.slug);
    expect(out.slice(2)).toEqual(expectedTail);
  });

  it('空清单等价于按标题排序', () => {
    const out = sortByReadingPath(pages, []).map((p) => p.slug);
    const expected = [...pages].sort((x, y) => x.title.localeCompare(y.title)).map((p) => p.slug);
    expect(out).toEqual(expected);
  });

  it('输出与输入集合完全相同（完整性），不修改入参', () => {
    const input = [...pages];
    const out = sortByReadingPath(input, ['a', 'a', 'b']);
    expect(out).toHaveLength(pages.length);
    expect(new Set(out.map((p) => p.slug))).toEqual(new Set(pages.map((p) => p.slug)));
    expect(input).toEqual(pages);
  });
});
