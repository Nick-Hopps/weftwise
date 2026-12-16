import { expect, it } from 'vitest';
import { searchPreview } from '../search-preview';

it.each(['若 a < TOKEN 且 b > 0 则通过', '\x60\x60\x60ts\nconst TOKEN = 1;\n\x60\x60\x60'])('保留比较式和代码内的真实命中 %s', raw => {
  const result = searchPreview('别的摘要', raw.replace('TOKEN', '\uE000context\uE001'), false);
  expect(result).toContain('<mark>context</mark>');
  expect(result).not.toContain('\x60');
});
