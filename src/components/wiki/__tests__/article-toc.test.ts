import { describe, expect, it } from 'vitest';
import { getActiveHeadingId } from '@/components/wiki/article-toc';
import { extractArticleToc } from '@/lib/article-toc';

describe('getActiveHeadingId', () => {
  const positions = [
    { id: 'first', top: 140 },
    { id: 'second', top: 520 },
    { id: 'third', top: 900 },
  ];

  it('判定线尚未经过首个标题时仍指向第一节', () => {
    expect(getActiveHeadingId(positions, 80)).toBe('first');
  });

  it('返回最后一个越过判定线的标题', () => {
    expect(getActiveHeadingId(positions, 600)).toBe('second');
    expect(getActiveHeadingId(positions, 1200)).toBe('third');
  });

  it('到达页尾时标记最后一节，目录跳到无法贴顶的小节时保留该小节', () => {
    expect(getActiveHeadingId(positions, 160, { scrolled: true, anchor: '' })).toBe('third');
    expect(getActiveHeadingId(positions, 160, { scrolled: true, anchor: 'second' })).toBe('second');
    expect(getActiveHeadingId(positions, 260, { scrolled: true, anchor: 'first' })).toBe('third');
  });

  it('短文无需滚动时默认第一节，仍可通过目录选择其他章节', () => {
    expect(getActiveHeadingId(positions, 80, { scrolled: false, anchor: '' })).toBe('first');
    expect(getActiveHeadingId(positions, 80, { scrolled: false, anchor: 'third' })).toBe('third');
  });

  it('没有标题时返回 null', () => {
    expect(getActiveHeadingId([], 80)).toBeNull();
  });

  it('长目录只测量少数标题，同高度时仍取最后一个到达判定线的标题', () => {
    let reads = 0;
    const headings = Array.from({ length: 1024 }, (_, i) => ({
      id: String(i),
      get top() { reads++; return Math.floor(i / 2); },
    }));
    expect(getActiveHeadingId(headings, 400)).toBe('801');
    expect(reads).toBeLessThanOrEqual(11);
  });

  it('自然带数字的标题与重复标题共存时，目录二分仍选中当前章节', () => {
    const titles = ['Plan 2', 'Now', 'Plan', 'Plan', 'End 1', 'End 2', 'End 3'];
    const headings = extractArticleToc(titles.map(title => '## ' + title).join('\n\n'));
    // 目录通过 getElementById 读取首个同名节点的坐标。
    const positions = headings.map(({ id }) => ({ id, top: 100 * headings.findIndex(h => h.id === id) }));
    expect(getActiveHeadingId(positions, 150)).toBe('now');
    expect(getActiveHeadingId(positions, 350)).toBe(headings[3].id);
    expect(headings[3].id).not.toBe(headings[0].id);
  });
});
