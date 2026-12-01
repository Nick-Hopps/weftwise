import { describe, expect, it } from 'vitest';
import { findAssetImageBlocks, restoreAssetImageLines } from '../asset-image-lines';

const U1 = '/api/assets/s/a.webp';
const U2 = '/api/assets/s/b.webp';
const HEAD1 = '> [!diagram] 📊 第一张图。';
const IMG1 = `> ![第一张图。](${U1})`;
const HEAD2 = '> [!diagram] 📊 第二张图。';
const IMG2 = `> ![第二张图。](${U2})`;

const BASE = [
  '# 标题',
  '',
  '## 第一节',
  '',
  '第一节的导语。',
  '',
  HEAD1,
  IMG1,
  '',
  '图后的说明。',
  '',
  '## 第二节',
  '',
  '第二节的导语。',
  '',
  HEAD2,
  IMG2,
  '',
].join('\n');

describe('findAssetImageBlocks', () => {
  it('找出图片行、callout 标题行、定位行与小节标题', () => {
    const blocks = findAssetImageBlocks(BASE);
    expect(blocks.map((b) => b.url)).toEqual([U1, U2]);
    expect(blocks[0]).toMatchObject({ imageLine: IMG1, headLine: HEAD1, anchorLine: '第一节的导语。', sectionLine: '## 第一节' });
  });
  it('正文里不带 callout 的图片行没有标题行', () => {
    const [block] = findAssetImageBlocks(`段落。\n\n![图](${U1})\n`);
    expect(block).toMatchObject({ imageLine: `![图](${U1})`, headLine: undefined, anchorLine: '段落。' });
  });
  it('围栏代码块里的不算；外链图片不算', () => {
    const md = ['```md', IMG1, '```', '', '![x](https://example.com/a.png)'].join('\n');
    expect(findAssetImageBlocks(md)).toEqual([]);
  });
});

describe('restoreAssetImageLines', () => {
  it('合规产物逐字节不变', () => {
    const output = BASE.replace('图后的说明。', '图后的说明。\n\n> [!quiz] ❓ 自测\n> 问题');
    expect(restoreAssetImageLines(BASE, output)).toEqual({ content: output, repaired: [], reinserted: [] });
  });
  it('图片行被改成裸链接：换回原行', () => {
    const output = BASE.replace(IMG1, `> [${U1}]`).replace(IMG2, `> [${U2}]`);
    const r = restoreAssetImageLines(BASE, output);
    expect(r.content).toBe(BASE);
    expect(r.repaired).toEqual([U1, U2]);
    expect(r.reinserted).toEqual([]);
  });
  it('标题行还在、图片行被删：插回标题行下面', () => {
    const output = BASE.replace(`${HEAD1}\n${IMG1}`, HEAD1);
    const r = restoreAssetImageLines(BASE, output);
    expect(r.content).toBe(BASE);
    expect(r.reinserted).toEqual([U1]);
  });
  it('整块被删：插回原来前一行之后', () => {
    const output = BASE.replace(`${HEAD1}\n${IMG1}\n\n`, '');
    const r = restoreAssetImageLines(BASE, output);
    expect(r.reinserted).toEqual([U1]);
    const lines = r.content.split('\n');
    const at = lines.indexOf('第一节的导语。');
    expect(lines.slice(at, at + 5)).toEqual(['第一节的导语。', '', HEAD1, IMG1, '']);
    expect(lines.indexOf('图后的说明。')).toBeGreaterThan(at + 3);
  });
  it('前一行也被改写：插到所在小节末尾', () => {
    const output = BASE.replace(`${HEAD1}\n${IMG1}\n\n`, '').replace('第一节的导语。', '改写过的导语。');
    const r = restoreAssetImageLines(BASE, output);
    const lines = r.content.split('\n');
    const img = lines.indexOf(IMG1);
    expect(lines[img - 1]).toBe(HEAD1);
    expect(img).toBeGreaterThan(lines.indexOf('图后的说明。'));
    expect(img).toBeLessThan(lines.indexOf('## 第二节'));
  });
  it('小节标题也找不到：插到文末', () => {
    const r = restoreAssetImageLines(BASE, '# 标题\n\n完全重写的正文。\n');
    const lines = r.content.trimEnd().split('\n');
    expect(lines.slice(-2)).toEqual([HEAD2, IMG2]);
    expect(r.reinserted).toEqual([U1, U2]);
    expect(lines).toContain(IMG1);
  });
  it('幂等', () => {
    const output = BASE.replace(`${HEAD1}\n${IMG1}\n\n`, '').replace(IMG2, `> [${U2}]`);
    const once = restoreAssetImageLines(BASE, output);
    expect(restoreAssetImageLines(BASE, once.content)).toEqual({ content: once.content, repaired: [], reinserted: [] });
  });
  it('图片被挪了位置但语法完好：不动', () => {
    const output = BASE.replace(`${HEAD1}\n${IMG1}\n\n`, '') + `\n${HEAD1}\n${IMG1}\n`;
    expect(restoreAssetImageLines(BASE, output).content).toBe(output);
  });
  it('baseline 没有图片：不动', () => {
    expect(restoreAssetImageLines('纯文字', '别的文字')).toEqual({ content: '别的文字', repaired: [], reinserted: [] });
  });
});

describe('restoreAssetImageLines 不得改坏别的内容（评审 I1–I3）', () => {
  const IMG = `![图](${U1})`;

  it('图在正文最前且被删：不插进 frontmatter', () => {
    const fm = '---\ntitle: T\ntags: [a]\n---\n';
    const r = restoreAssetImageLines(`${fm}${IMG}\n\n正文。\n`, `${fm}\n正文。\n`);
    expect(r.content.startsWith(fm)).toBe(true);
    expect(r.content).toContain(IMG);
    expect(r.reinserted).toEqual([U1]);
  });
  it('frontmatter 里出现同一地址：那一行不动', () => {
    const output = `---\ntitle: T\ncover: ${U1}\n---\n\n正文。\n`;
    const r = restoreAssetImageLines(`---\ntitle: T\n---\n\n${IMG}\n\n正文。\n`, output);
    expect(r.content).toContain(`cover: ${U1}\n---`);
    expect(r.content).toContain(IMG);
  });
  it('定位行是空的引用行：不插进别的 callout', () => {
    const base = `> [!example] 例\n> 文\n>\n> ![图](${U1})\n\n尾。\n`;
    const quiz = '> [!quiz] 测\n> 问\n>\n> ---\n>\n> 答';
    const r = restoreAssetImageLines(base, `${quiz}\n\n> [!example] 例\n> 文\n\n尾。\n`);
    expect(r.content).toContain(quiz);
    expect(r.content).toContain(`> ![图](${U1})`);
  });
  it('定位行是表格分隔行：不拆开表格', () => {
    const table = '| a | b |\n|---|---|\n| 1 | 2 |';
    const base = `${table}\n\n| c | d |\n|---|---|\n${IMG}\n`;
    const r = restoreAssetImageLines(base, `${table}\n\n| c | d |\n|---|---|\n`);
    expect(r.content).toContain(table);
    expect(r.content).toContain(IMG);
  });
  it('定位行在产物里出现多次：不用它，退到小节末尾', () => {
    const base = `## 甲\n\n重复句。\n\n## 乙\n\n重复句。\n\n${IMG}\n`;
    const r = restoreAssetImageLines(base, '## 甲\n\n重复句。\n\n## 乙\n\n重复句。\n');
    const lines = r.content.split('\n');
    expect(lines.indexOf(IMG)).toBeGreaterThan(lines.indexOf('## 乙'));
  });
  it('定位行在 callout 里：插到那个 callout 之后，不拆开它', () => {
    const callout = '> [!intuition] 直觉\n> 第一句。\n> 第二句。';
    const base = `> [!intuition] 直觉\n> 第一句。\n\n${IMG}\n`;
    const r = restoreAssetImageLines(base, `${callout}\n\n尾。\n`);
    expect(r.content).toContain(callout);
    expect(r.content).toContain(IMG);
  });
  it('地址只是一段正文里的普通链接：整行保留，图另行插回', () => {
    const prose = `这是一段重要讲解，参见[这张图](${U1})，后面还有文字。`;
    const r = restoreAssetImageLines(`导语。\n\n${IMG}\n`, `导语。\n\n${prose}\n`);
    expect(r.content).toContain(prose);
    expect(r.content).toContain(IMG);
    expect(r.repaired).toEqual([]);
    expect(r.reinserted).toEqual([U1]);
  });
  it('表格单元格里的链接：整行保留', () => {
    const row = `| [图](${U1}) | 重要说明 |`;
    const r = restoreAssetImageLines(`导语。\n\n${IMG}\n`, `导语。\n\n| a | b |\n|---|---|\n${row}\n`);
    expect(r.content).toContain(row);
  });
  it('地址是另一张图地址的前缀：不误伤那张图', () => {
    const other = '![新图](/api/assets/s/a.webp2)';
    const r = restoreAssetImageLines(`导语。\n\n${IMG}\n`, `导语。\n\n${other}\n`);
    expect(r.content).toContain(other);
    expect(r.content).toContain(IMG);
  });
  it('整行只有被改写的链接形态：仍按改坏换回', () => {
    for (const bad of [`[${U1}]`, `[图](${U1})`, `> [${U1}]`, `<${U1}>`, U1]) {
      const base = bad.startsWith('>') ? `导语。\n\n> ![图](${U1})\n` : `导语。\n\n${IMG}\n`;
      const r = restoreAssetImageLines(base, `导语。\n\n${bad}\n`);
      expect(r.content, bad).toBe(base);
      expect(r.repaired, bad).toEqual([U1]);
    }
  });
  it('两个 callout 标题行相同：不把图插到另一个 callout 里', () => {
    const head = '> [!diagram] 📊 图';
    const base = `甲。\n\n${head}\n> ![一](${U1})\n\n乙。\n\n${head}\n> ![二](${U2})\n`;
    const r = restoreAssetImageLines(base, `甲。\n\n${head}\n> ![一](${U1})\n\n乙。\n\n${head}\n`);
    const lines = r.content.split('\n');
    expect(lines.indexOf(`> ![二](${U2})`)).toBeGreaterThan(lines.indexOf('乙。'));
  });
});
