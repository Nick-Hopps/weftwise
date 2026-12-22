// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { appendSelectedFiles, fileKey } from '../ingest-files';

function file(name: string, content = 'x', lastModified = 1000) {
  return new File([content], name, { lastModified });
}

it('文件身份由名称、大小和修改时间组成', () => {
  expect(fileKey(file('a.md', 'abc', 123))).toBe('a.md::3::123');
});

it('追加选中文件按先选顺序去重，同名不同大小或修改时间视为不同文件', () => {
  const a = file('a.md', 'x', 1);
  const b = file('b.md', 'yy', 2);
  const aAgain = file('a.md', 'x', 1);
  const aChangedSize = file('a.md', 'xxx', 1);
  const aChangedTime = file('a.md', 'x', 9);

  expect(appendSelectedFiles([a, b], [aAgain, aChangedSize, b]).map((f) => f.name)).toEqual([
    'a.md',
    'b.md',
    'a.md',
  ]);
  expect(appendSelectedFiles([], [a, aAgain, aChangedTime])).toHaveLength(2);
  expect(appendSelectedFiles([a], [])).toEqual([a]);
});
