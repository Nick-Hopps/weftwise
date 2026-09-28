import { describe, expect, it } from 'vitest';
import { groupPagesInOrder } from '../sidebar-order';

const keyOf = (p: { group: string }) => p.group;

describe('groupPagesInOrder', () => {
  it('保留输入顺序（/api/pages 已按学习路线排好），不按标题重排', () => {
    const pages = [
      { slug: 'z', title: 'Z', group: 'g' },
      { slug: 'a', title: 'A', group: 'g' },
    ];
    expect(groupPagesInOrder(pages, keyOf)).toEqual([['g', pages]]);
  });

  it('组间按「组内首篇在输入中的位置」排序，而非组名字典序', () => {
    const pages = [
      { slug: 'b1', title: 'B1', group: 'beta' },
      { slug: 'a1', title: 'A1', group: 'alpha' },
      { slug: 'b2', title: 'B2', group: 'beta' },
    ];
    const groups = groupPagesInOrder(pages, keyOf);
    expect(groups.map(([key]) => key)).toEqual(['beta', 'alpha']);
    expect(groups[0][1].map((p) => p.slug)).toEqual(['b1', 'b2']);
  });
});
