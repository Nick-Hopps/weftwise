// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { appendSelectedFiles, fileKey, uploadSelectedFiles } from '../ingest-files';

function file(name: string, content = 'x', lastModified = 1000) {
  return new File([content], name, { lastModified });
}

it('候选键由名称、大小和修改时间组成', () => {
  expect(fileKey(file('a.md', 'abc', 123))).toBe('a.md::3::123');
});

it('追加选中文件按先选顺序去重，同名不同大小或修改时间视为不同文件', async () => {
  const a = file('a.md', 'x', 1);
  const b = file('b.md', 'yy', 2);
  const aAgain = file('a.md', 'x', 1);
  const aChangedSize = file('a.md', 'xxx', 1);
  const aChangedTime = file('a.md', 'x', 9);

  expect((await appendSelectedFiles([a, b], [aAgain, aChangedSize, b])).map((f) => f.name)).toEqual([
    'a.md',
    'b.md',
    'a.md',
  ]);
  expect(await appendSelectedFiles([], [a, aAgain, aChangedTime])).toHaveLength(2);
  expect(await appendSelectedFiles([a], [])).toEqual([a]);
});

it('同名、同大小、同修改时间仍需比对原始字节，包括最后一片', async () => {
  const start = 'x'.repeat(1024 * 1024);
  const a = file('结果.txt', start + '11');
  const b = file('结果.txt', start + '12');
  const copy = file('结果.txt', start + '12');
  const selected = await appendSelectedFiles([a], [b, a, copy]);
  expect(selected).toHaveLength(2);
  expect(selected[0]).toBe(a);
  expect(selected[1]).toBe(b);
});

it('字节相同而声明的字符集不同，仍保留两份供服务端按声明解码', async () => {
  const file = (charset: string) => new File(['abc'], 'note.txt', {
    lastModified: 10, type: 'text/plain; charset=' + charset,
  });
  const selected = await appendSelectedFiles([file('gbk')], [file('utf-8')]);
  expect(selected.map(f => f.type)).toEqual(['text/plain; charset=gbk', 'text/plain; charset=utf-8']);
});

it.each([['a'.repeat(252), 'a'.repeat(249)], ['文'.repeat(84), '文'.repeat(83)]])(
  'UTF-8 截断后可能占用同一版本名的文件按选择顺序上传 %#', async (original, prefix) => {
    const files = [file(original + '.md'), file(prefix + '-v2.md'), file('other.pdf')];
    const started: string[] = [];
    let release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    const pending = uploadSelectedFiles(files, async item => {
      started.push(item.name);
      if (item === files[0]) await slow;
    });
    const firstWave = [...started];
    release();
    await pending;
    expect(firstWave).toEqual([files[0].name, 'other.pdf']);
    expect(started).toEqual([files[0].name, 'other.pdf', files[1].name]);
  },
);

it('不同文件最多同时上传三个，同名与版本文件依次上传，失败不打乱原顺序或阻断后续', async () => {
  const files = [file('A.md'), file('a.md', 'xx'), file('a-v2.md'), file('b.md'), file('c.md'), file('d.md')];
  let finish!: () => void;
  const slow = new Promise<void>(resolve => { finish = resolve; });
  const started: string[] = [];
  let active = 0;
  let peak = 0;
  const pending = uploadSelectedFiles(files, async item => {
    started.push(item.name);
    peak = Math.max(peak, ++active);
    if (item === files[0]) await slow;
    await Promise.resolve();
    active--;
    if (item === files[1]) throw new Error('bad file');
    return item.name;
  });
  expect(started).toEqual(['A.md', 'b.md', 'c.md']);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(started).toEqual(['A.md', 'b.md', 'c.md', 'd.md']);
  finish();
  const results = await pending;
  expect(peak).toBe(3);
  expect(started.slice(-2)).toEqual(['a.md', 'a-v2.md']);
  expect(results.map(r => r.status === 'fulfilled' ? r.value : r.reason.message))
    .toEqual(['A.md', 'bad file', 'a-v2.md', 'b.md', 'c.md', 'd.md']);
});
