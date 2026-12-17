// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { afterEach, expect, it } from 'vitest';
import {
  comparisonLines,
  getDraft,
  storeDraft,
  removeDraft,
  mergeNonOverlapping,
  wrapEditorSelection,
  carryReadingPosition,
  takeReadingPosition,
} from '../editor-state';

const base = {
  subjectId: 'one',
  slug: 'math/a',
  version: 'a'.repeat(64),
  title: 'Introduction',
  raw: 'Title\nBody\nEnd',
};
afterEach(() => sessionStorage.clear());

it('草稿按主题和完整 slug 隔离，晚到的保存不能移除下一次输入', () => {
  const draft = { base, text: 'edited', cursor: 3, ratio: 0.2 };
  expect(storeDraft(draft)).toBe(true);
  expect(getDraft('two', base.slug)).toBeNull();
  expect(getDraft('one', 'a')).toBeNull();
  expect(getDraft('one', base.slug)).toEqual(draft);
  removeDraft(base, 'older');
  expect(getDraft('one', base.slug)).toEqual(draft);
  removeDraft(base, 'edited');
  expect(getDraft('one', base.slug)).toBeNull();
});

it('只自动合并不同区域的单处改动。重叠、同一落点的不同新增必须手动选择', () => {
  expect(mergeNonOverlapping(base.raw, 'Title\nChanged\nEnd', base.raw + '\nNew')).toBe(
    'Title\nChanged\nEnd\nNew',
  );
  expect(mergeNonOverlapping(base.raw, base.raw + '\nMore', 'Updated\nBody\nEnd')).toBe(
    'Updated\nBody\nEnd\nMore',
  );
  expect(mergeNonOverlapping(base.raw, 'Title\nMine\nEnd', 'Title\nNew\nEnd')).toBeNull();
  expect(mergeNonOverlapping(base.raw, base.raw + '\nA', base.raw + '\nB')).toBeNull();
  expect(mergeNonOverlapping(base.raw, 'Same', 'Same')).toBe('Same');
  expect(mergeNonOverlapping('a\r\nb\r\n', 'A\r\nb\r\n', 'a\r\nB\r\n')).toBe('A\r\nB\r\n');
});
it('专用语法保留选区和前后文本，块级格式从新行开始', () => {
  expect(wrapEditorSelection('ab词条c', 2, 4, '[[', ']]', 'text')).toEqual({
    text: 'ab[[词条]]c',
    start: 4,
    end: 6,
  });
  expect(wrapEditorSelection('A', 1, 1, '\n## ', '', 'Title')).toEqual({
    text: 'A\n## Title',
    start: 5,
    end: 10,
  });
  expect(wrapEditorSelection('A\n', 2, 2, '\n> ', '', 'quote').text).toBe('A\n> quote');
});
it('位置传递只消费一次，不会把阅读进度、历史导航或其它主题带入编辑动作', () => {
  const position = { ratio: 0.28, headingId: 'intro', block: null };
  carryReadingPosition('editor', 'one', 'a', position);
  expect(takeReadingPosition('editor', 'two', 'a')).toBeNull();
  expect(takeReadingPosition('reader', 'one', 'a')).toBeNull();
  expect(takeReadingPosition('editor', 'one', 'a')).toEqual(position);
  expect(takeReadingPosition('editor', 'one', 'a')).toBeNull();
});

it('空行、相邻插删和相同内容可从对比还原，超大输入回退到原文且不截断', () => {
  const values = ['a', 'b', '', 'a\n', '\n', 'a\nb\nc', 'x\na\nx', 'x\n\ny', 'b\na\nb', 'x\r\ny'];
  for (const left of values)
    for (const right of values) {
      const rows = comparisonLines(left, right)!;
      expect(
        rows
          .map((row) => row.local)
          .filter((v) => v !== undefined)
          .join('\n'),
      ).toBe(left);
      expect(
        rows
          .map((row) => row.remote)
          .filter((v) => v !== undefined)
          .join('\n'),
      ).toBe(right);
    }
  expect(comparisonLines('a\n'.repeat(1600), 'b\n'.repeat(1600))).toBeNull();
  expect(comparisonLines('z'.repeat(401000), 'a')).toBeNull();
});
