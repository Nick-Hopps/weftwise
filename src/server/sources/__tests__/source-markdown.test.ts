import { it, expect } from 'vitest';
import { createArticleParser } from '@/lib/article-toc';
import { parseSourceMarkdown } from '../source-markdown';
import { chunkText } from '../source-chunker';
import { VerificationExcerpts } from '../../agents/runtime/verification-excerpts';

const parser = createArticleParser(true);
const rows = Array.from({ length: 302 }, (_, i) => '|**' + i + '** 号测量记录|− ' + i + '%|隐藏' + i + '|');
const table = ['|测量|值|', '|:---|---:|', ...rows];

it.each(['\n', '\r', '\r\n'])('长表分段必须和整篇的全部节点、行号和偏移一致 %j', nl => {
  const smallTables = Array.from({ length: 14 }, () => [...table.slice(0, 25), '']).flat();
  const text = ['值为[−][id] 25%。', '', ...table, '', ...smallTables, '后文。', '', '[id]: https://example.org/', ''].join(nl);
  expect(text.length).toBeGreaterThan(16_384);
  expect(parseSourceMarkdown(text)).toEqual(parser.parse(text));

  const e = new VerificationExcerpts();
  const chunks = chunkText(text, 'markdown');
  for (const quote of ['25%', '301%', '隐藏301']) expect(chunks.some(c => e.hasSource(c, quote))).toBe(false);
  expect(chunks.some(c => e.hasSource(c, '− 301%'))).toBe(true);
  expect(chunks.some(c => e.hasSource(c, '后文'))).toBe(true);
});

it.each([
  ['~~~', '~~~'], ['$$', '$$'], ['<!--', '-->'], ['---', '---'],
  ['> 引文', ''], ['[说明]: https://example.org/', ''], ['导言', '结论'],
])('不能把其他结构内部或紧邻段落的表格行当作独立表格 %s', (before, after) => {
  const text = [before, ...table, ...rows, ...rows, after, '', '|A|B|', '|---|', ...rows].join('\n');
  expect(text.length).toBeGreaterThan(16_384);
  expect(parseSourceMarkdown(text)).toEqual(parser.parse(text));
});

it.each(['\n', '\r', '\r\n'])('长表跨批次时 Unicode 分隔字符后的竖线仍属于当前行 %j', nl => {
  for (const sep of ['\u2028', '\u2029']) {
    for (const boundaries of [[127], [255], [127, 255]]) {
      const data = Array.from({ length: 260 }, (_, i) => '|' + i + (boundaries.includes(i) ? sep : '') + '|−' + i + '%|');
      const text = ['|编号|值|', '|--|--|', ...data, '', '后文。'.repeat(5500)].join(nl);
      expect(parseSourceMarkdown(text)).toEqual(parser.parse(text));
    }
  }
});
