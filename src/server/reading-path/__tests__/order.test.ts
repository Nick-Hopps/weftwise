import { describe, expect, it } from 'vitest';
import { applyPlacements, pruneOrder, repairOrder } from '../order';

const titles = new Map([
  ['a', 'A'],
  ['b', 'B'],
  ['c', 'C'],
  ['d', 'D'],
  ['e', 'E'],
]);
const titleOf = (slug: string) => titles.get(slug) ?? slug;

describe('repairOrder', () => {
  it('合法排列原样返回', () => {
    expect(repairOrder(['c', 'a', 'b'], ['a', 'b', 'c'], [], titleOf)).toEqual(['c', 'a', 'b']);
  });

  it('丢弃未知与重复 slug', () => {
    expect(repairOrder(['a', 'x', 'b', 'a', 'c'], ['a', 'b', 'c'], [], titleOf)).toEqual(['a', 'b', 'c']);
  });

  it('缺失页按旧清单中的前驱位置补回', () => {
    // 旧序 a b c d；模型漏了 c → c 应紧跟其旧前驱 b
    expect(repairOrder(['d', 'a', 'b'], ['a', 'b', 'c', 'd'], ['a', 'b', 'c', 'd'], titleOf)).toEqual([
      'd',
      'a',
      'b',
      'c',
    ]);
  });

  it('旧序首位缺失时补到最前', () => {
    expect(repairOrder(['b', 'c'], ['a', 'b', 'c'], ['a', 'b', 'c'], titleOf)).toEqual(['a', 'b', 'c']);
  });

  it('旧序也没有的缺失页按标题追加末尾', () => {
    expect(repairOrder(['b'], ['a', 'b', 'e', 'd'], ['b'], titleOf)).toEqual(['b', 'a', 'd', 'e']);
  });
});

describe('applyPlacements', () => {
  it('after=null 插到最前，after=slug 插到其后', () => {
    const { order, warnings } = applyPlacements(
      ['a', 'b', 'c'],
      [
        { slug: 'x', after: null },
        { slug: 'y', after: 'b' },
      ],
      new Set(['a', 'b', 'c']),
    );
    expect(order).toEqual(['x', 'a', 'b', 'y', 'c']);
    expect(warnings).toEqual([]);
  });

  it('锚点可以是同批先插入的新页（新页间相对顺序）', () => {
    const { order } = applyPlacements(
      ['a', 'b'],
      [
        { slug: 'x', after: 'a' },
        { slug: 'y', after: 'x' },
      ],
      new Set(['a', 'b']),
    );
    expect(order).toEqual(['a', 'x', 'y', 'b']);
  });

  it('锚点不在允许集合 → 追加末尾并告警', () => {
    const { order, warnings } = applyPlacements(
      ['a', 'b'],
      [{ slug: 'x', after: 'zzz' }],
      new Set(['a', 'b']),
    );
    expect(order).toEqual(['a', 'b', 'x']);
    expect(warnings).toHaveLength(1);
  });

  it('已在清单中的 slug 先移除再按新锚点放置，不产生重复', () => {
    const { order } = applyPlacements(['a', 'x', 'b'], [{ slug: 'x', after: 'b' }], new Set(['a', 'b']));
    expect(order).toEqual(['a', 'b', 'x']);
  });
});

describe('pruneOrder', () => {
  it('剔除失效 slug 并去重', () => {
    expect(pruneOrder(['a', 'gone', 'b', 'a'], new Set(['a', 'b']))).toEqual(['a', 'b']);
  });
});
