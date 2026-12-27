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

describe('补回提示框内图片时不重复复制含图标题', () => {
  it.each([U1, U2])('标题图与下一行图片 %s 均按原稿次数恢复', detail => {
    const head = '> [!diagram] 图例 ![标题图](' + U1 + ')';
    const second = '> ![细节](' + detail + ')';
    const original = head + '\n' + second;
    for (const next of ['新正文。', head, second, head.replace('图例', '新标题'), '> [!diagram] 新标题']) {
      const result = restoreAssetImageLines(original, next);
      expect(result.content).toContain(next);
      expect(result.keptDraft).toBeUndefined();
      expect(result.content.match(/!\[标题图\]/g)).toHaveLength(1);
      expect(result.content.match(/!\[细节\]/g)).toHaveLength(1);
      expect(findAssetImageBlocks(result.content).map(block => block.url).sort()).toEqual([U1, detail]);
      expect(restoreAssetImageLines(original, result.content)).toEqual({ content: result.content, repaired: [], reinserted: [] });
      expect(restoreAssetImageLines(original, next, 'repair-only').content).toBe(next);
    }
  });

  it('含多处或引用式图片的旧标题不覆盖已修改的标题，保留另加的新图', () => {
    const extra = '/api/assets/s/new.webp';
    const original = '> [!diagram] 旧图例 ![甲][a] ![乙](' + U2 + ')\n> ![丙](' + U1 + ')\n\n[a]: ' + U1;
    const next = '> [!diagram] 新标题 ![新甲](' + U1 + ') ![新图](' + extra + ')';
    const result = restoreAssetImageLines(original, next);
    expect(result.content).toContain(next);
    expect(result.content).not.toContain('旧图例');
    expect(result.content).toContain('![乙](' + U2 + ')');
    expect(result.content).toContain('![丙](' + U1 + ')');
    expect(findAssetImageBlocks(result.content).map(block => block.url).sort()).toEqual([U1, U1, U2, extra]);
    expect(restoreAssetImageLines(original, result.content).content).toBe(result.content);
  });
});

describe('按写入时的公式结构识别图片', () => {
  const image = '![x](' + U1 + ')';
  it.each(['新文。\\(' + image + '^2\\)', '\\[\n' + image + '\n\\]'])('不把公式中的 %s 当成正文图片', hidden => {
    expect(findAssetImageBlocks(hidden)).toEqual([]);
    expect(restoreAssetImageLines(image, hidden)).toEqual({
      content: image, repaired: [], reinserted: [], keptDraft: true,
    });
    expect(restoreAssetImageLines(hidden, '新稿。')).toEqual({ content: '新稿。', repaired: [], reinserted: [] });
  });

  it.each(['restore', 'repair-only'] as const)('%s 不报告隐藏残行已恢复，公式外仍能按原稿修复', mode => {
    const broken = '[' + U1 + ']';
    const hidden = '\\[\n' + broken + '\n\\]';
    const result = restoreAssetImageLines(image, hidden, mode);
    expect(result.repaired).toEqual([]);
    expect(result.content).toBe(mode === 'restore' ? image : hidden);
    const lead = '导语 \\(a\\)。\r\n\r\n';
    expect(restoreAssetImageLines(image, lead + broken, mode)).toEqual({
      content: lead + image, repaired: [U1], reinserted: [],
    });
  });

  it.each(['restore', 'repair-only'] as const)('%s 公式内外有同址残行时只修可见的一处', mode => {
    const broken = '[' + U1 + ']';
    for (const eol of ['\n', '\r\n']) {
      const lead = ['\\[x^2\\]', '', '\\[', broken, '\\]', '', ''].join(eol);
      expect(restoreAssetImageLines(image, lead + broken, mode)).toEqual({
        content: lead + image, repaired: [U1], reinserted: [],
      });
      expect(findAssetImageBlocks(lead + image).map(block => block.url)).toEqual([U1]);
    }
  });

  it('原生公式按写入侧转换后出现的单个回车也是换行', () => {
    const lead = '\\[\r\nx\r\n\\]\r\n\r\n';
    expect(findAssetImageBlocks(lead + image)).toHaveLength(1);
  });
});

describe('增量合并只修复同一地址的坏图', () => {
  it.each(['repair-only', 'restore'] as const)('%s 列表首行坏图只替换段落内容，保留编号、引用和任务勾选框', mode => {
    const image = '![图](' + U1 + ')';
    for (const marker of ['- ', '12) ', '> - ', '- > ', '- - ', '- [x] ', '- [ ] ']) {
      const original = marker + image + '\n\n尾段。';
      const next = original.replace(image, '[' + U1 + ']');
      expect(restoreAssetImageLines(original, next, mode), marker)
        .toEqual({ content: original, repaired: [U1], reinserted: [] });
      const link = marker + image.slice(1);
      expect(restoreAssetImageLines(original + '\n\n' + link, next + '\n\n' + link, mode).content)
        .toBe(original + '\n\n' + link);
    }
  });

  it('新稿首行列表里的普通文字及非列表行中的地址不作为残行', () => {
    const image = '![图](' + U1 + ')';
    for (const next of ['- 参考 [' + U1 + ']', '上句\n2. [' + U1 + ']', '- ' + U1 + ' 供下载']) {
      expect(restoreAssetImageLines('- ' + image, next, 'repair-only').content).toBe(next);
    }
  });

  it.each(['1. 说明', '1. 说明\n    - 内层', '> 1. 说明', '> > 1. 说明'])(
    '列表图整行丢失后补回的是真实图片，重复还原不会继续增加 %s', title => {
      const prefix = title.match(/^(?:> )+/)?.[0] ?? '';
      const image = '![原图](' + U1 + ')';
      const original = title + '\n' + prefix.trimEnd() + '\n' + prefix + (title.includes('内层') ? '      ' : '    ') + image;
      for (const next of [title + '\n\n更新说明。', '更新说明。']) {
        const fixed = restoreAssetImageLines(original, next);
        expect(fixed.content).toContain('更新说明。');
        expect(fixed.reinserted).toEqual([U1]);
        expect(findAssetImageBlocks(fixed.content).map(block => block.url)).toEqual([U1]);
        expect(restoreAssetImageLines(original, fixed.content)).toEqual({ content: fixed.content, repaired: [], reinserted: [] });
        expect(restoreAssetImageLines(original, next, 'repair-only').content).toBe(next);
      }
    });

  it.each(['repair-only', 'restore'] as const)('%s 保留列表内图片的容器缩进，跳过真正的代码节点', mode => {
    for (const [title, indent] of [
      ['1. 说明', '    '], ['1. 说明\n    - 内层', '      '], ['> 1. 说明', '>     '],
    ]) {
      const code = '    [' + U1 + ']\n\n>     [' + U1 + ']\n\n';
      const prefix = title + (title.startsWith('>') ? '\n>\n' : '\n\n') + indent;
      const original = code + prefix + '![图](' + U1 + ')';
      const next = code + prefix + '[' + U1 + ']';
      const result = restoreAssetImageLines(original, next, mode);
      expect(result, title).toEqual({ content: original, repaired: [U1], reinserted: [] });
      expect(restoreAssetImageLines(original, result.content, mode).content).toBe(original);
    }
  });

  it.each(['![' + U1 + ']', '![](' + U1, '![图](' + U1])('修复显式图片残行 %s，保留成形的普通链接', broken => {
    const image = '![图](' + U1 + ')';
    const link = '[下载](' + U1 + ')';
    const result = restoreAssetImageLines(image, link + '\n\n' + broken, 'repair-only');
    expect(result).toEqual({ content: link + '\n\n' + image, repaired: [U1], reinserted: [] });
  });

  it.each(['repair-only', 'restore'] as const)('%s 行内说明和图注同时更新时保住原位置', mode => {
    const image = '![图](' + U1 + ')';
    const old = '原说明 ![乙](' + U1 + ')\n\n' + image;
    const kept = '新说明 ' + image;
    const result = restoreAssetImageLines(old, kept + '\n\n[' + U1 + ']', mode);
    expect(result).toEqual({ content: kept + '\n\n' + image, repaired: [U1], reinserted: [] });
  });

  it.each(['repair-only', 'restore'] as const)('%s 优先匹配原位保留的行内图和表格图，独立残行只补一次', mode => {
    const image = '![图](' + U1 + ')';
    const path = '[' + U1 + ']';
    for (const fragment of ['说明 ' + image, '| 示意图 |\n| --- |\n| ' + image + ' |']) {
      for (const reverse of [true, false]) {
        const pair = (one: string, two: string) => (reverse ? [two, one] : [one, two]).join('\n\n');
        const old = pair(image, fragment);
        for (const kept of [fragment, fragment.replace('说明', '改过的说明'), fragment.replace('![图]', '![新图注]')]) {
          const next = pair(path, kept);
          const result = restoreAssetImageLines(old, next, mode);
          expect(result).toEqual({ content: pair(image, kept), repaired: [U1], reinserted: [] });
          expect(restoreAssetImageLines(old, result.content, mode).content).toBe(result.content);
        }
      }
    }
  });

  it.each([
    '下载 [图](' + U1 + ')',
    '下载 [**图**](' + U1 + ' "查看原图")',
    '原图下载 [<b>图</b>](' + U1 + ')',
    '原图下载 [<span>**图**</span>][ref]\n\n[ref]: ' + U1,
    '原图下载 [图<!--备注-->](' + U1 + ')',
    '原图下载 [<br>图](' + U1 + ')',
    '下载 [图][ref]\n\n[ref]: ' + U1,
    '[图][]\n\n[图]: ' + U1,
    '查看 [图]\n\n[图]: ' + U1,
    '| 下载 |\n| --- |\n| [图](' + U1 + ') |',
  ])('旧稿的普通链接换行或改为行内写法也不能当成坏图 %s', original => {
    const image = '![图](' + U1 + ')';
    const base = image + '\n\n' + original;
    const next = '下载\n' + image.slice(1);
    expect(restoreAssetImageLines(base, next, 'repair-only')).toEqual({ content: next, repaired: [], reinserted: [] });
    const restored = restoreAssetImageLines(base, next);
    expect(restored.content).toContain(next);
    expect(findAssetImageBlocks(restored.content)).toMatchObject([{ url: U1 }]);
    expect(restored.repaired).toEqual([]);
  });

  it('同址不同名或同名不同址的旧链接不干扰丢失感叹号的原图', () => {
    const image = '![图](' + U1 + ')';
    const base = image + '\n\n[下载](' + U1 + ') [图](' + U2 + ')';
    expect(restoreAssetImageLines(base, image.slice(1), 'repair-only').content).toBe(image);
    const code = image + '\n\n下载 [`<b>`图`</b>`](' + U1 + ')';
    expect(restoreAssetImageLines(code, image.slice(1), 'repair-only').content).toBe(image);
  });

  it.each(['restore', 'repair-only'] as const)('%s 只填补缺口，不动已改好图注的图片', mode => {
    const old = '![甲](' + U1 + ')';
    const present = '![改过](' + U1 + ')';
    for (const separator of ['\n\n', '\r\n\r\n']) {
      const base = old + separator + old;
      const bare = '[' + U1 + ']';
      const next = present + separator + bare;
      const fixed = restoreAssetImageLines(base, next, mode);
      expect(fixed).toEqual({ content: present + separator + old, repaired: [U1], reinserted: [] });
      expect(restoreAssetImageLines(base, fixed.content, mode).content).toBe(fixed.content);
    }
  });

  it.each(['restore', 'repair-only'] as const)('%s 明确图注和裸路径同时出现时一次补齐，不依赖新旧稿的顺序', mode => {
    const a = '![甲](' + U1 + ')';
    const b = '![乙](' + U1 + ')';
    const bare = '[' + U1 + ']';
    for (const base of [[a, b], [b, a]]) {
      for (const next of [[a.slice(1), bare], [bare, a.slice(1)]]) {
        const original = base.join('\n\n');
        const result = restoreAssetImageLines(original, next.join('\n\n'), mode);
        const content = next.map(line => line === bare ? b : a).join('\n\n');
        expect(result).toEqual({ content, repaired: [U1, U1], reinserted: [] });
        expect(restoreAssetImageLines(original, content, mode)).toEqual({ content, repaired: [], reinserted: [] });
      }
    }
  });

  it('还原不同坏法，保留图前后的新内容，重复执行无变化', () => {
    const next = BASE.replace(IMG1, `> [${U1}]`).replace(IMG2, IMG2.replace('!', '')) + '新增材料。';
    const fixed = restoreAssetImageLines(BASE, next, 'repair-only');
    expect(fixed).toEqual({ content: BASE + '新增材料。', repaired: [U1, U2], reinserted: [] });
    expect(restoreAssetImageLines(BASE, fixed.content, 'repair-only')).toEqual({
      content: fixed.content, repaired: [], reinserted: [],
    });
  });

  it('不补删图，不覆盖新地址、图注、普通下载链接、行内说明、代码或页头', () => {
    for (const next of [
      '重新组织后的介绍。',
      `> ![换图](${U1}2)`, `> ![改正的年代](${U1})`, `[下载原图](${U1})`,
      `正文 [${U1}]`, `| [${U1}] | 保留 |`, `> ~~~\n> [${U1}]\n> ~~~`,
      `---\n[${U1}]\n---\n正文`, `> [${U1}2]`, `> [/api/assets/other/a.webp]`,
      `  ~~~~md\n~~~\n[${U1}]\n  ~~~~`, `    [${U1}]`, `---\r\n[${U1}]\r\n---\r\n正文`,
    ]) {
      expect(restoreAssetImageLines(BASE, next, 'repair-only'), next).toEqual({
        content: next, repaired: [], reinserted: [],
      });
    }
  });

  it('带回车的围栏和引用内缩进代码不修复，紧随其后的正常图片仍修复', () => {
    const example = ['> ~~~md', '> [' + U1 + ']', '> ~~~', '', '>     [' + U1 + ']', ''].join('\r\n');
    const next = example + '\r\n> [' + U1 + ']\r\n';
    expect(restoreAssetImageLines(BASE, next, 'repair-only')).toEqual({
      content: example + '\r\n' + IMG1 + '\r\n', repaired: [U1], reinserted: [],
    });
    expect(restoreAssetImageLines('>     ![示例](' + U1 + ')', next, 'repair-only').content).toBe(next);
  });

  it('同址图注不唯一时不猜，不把原稿行内的其他文字带入新稿', () => {
    const next = `> [${U1}]`;
    for (const old of [BASE + `\n> ![另一图注](${U1})`, `解释 ![图](${U1})`]) {
      expect(restoreAssetImageLines(old, next, 'repair-only').content).toBe(next);
    }
  });

  it('同名链接原本就存在或图片完整时，不把链接多画成一幅图', () => {
    const link = IMG1.slice(3);
    const both = BASE + '\n' + link;
    for (const [old, next] of [
      [both, both], [both, both.replace(IMG1, '')], [BASE, both],
      [BASE, both.replace(IMG1, `> ![新图注](${U1})`)],
    ]) {
      expect(restoreAssetImageLines(old, next, 'repair-only')).toEqual({
        content: next, repaired: [], reinserted: [],
      });
    }
  });

  it('正确识别同址引用式图片和独占行引用式链接，换行不扩大相邻文本的范围', () => {
    const image = IMG1.slice(2);
    for (const next of [
      '![图一][same]\n\n[same]: ' + U1 + '\n\n' + image.slice(1),
      '请看\n[' + U1 + ']\n\n[' + U1 + ']: https://example.org',
      '> 请看\n> [' + U1 + ']\n\n[' + U1 + ']: /another.pdf',
    ]) {
      expect(restoreAssetImageLines(image, next, 'repair-only'), next).toEqual({
        content: next, repaired: [], reinserted: [],
      });
    }
  });

  it.each([
    ['列表围栏', '- ~~~md\n  目标\n  ~~~'],
    ['跨行行内代码', '示例 `第一行\n目标\n末行`'],
    ['末列省略的表格', '图 | 说明\n--- | ---\n目标'],
  ])('只修复%s外面的残行，示例也不能充当原图', (_label, template) => {
    const example = template.replace('目标', `[${U1}]`);
    const next = example + `\n\n> [${U1}]`;
    expect(restoreAssetImageLines(BASE, next, 'repair-only')).toEqual({
      content: example + '\n\n' + IMG1, repaired: [U1], reinserted: [],
    });
    const fake = template.replace('目标', IMG1.slice(2));
    expect(restoreAssetImageLines(fake, next, 'repair-only').content).toBe(next);
  });
});

describe('findAssetImageBlocks', () => {
  it.each(['![图][fig]', '![fig][]', '![fig]'])('旧稿引用式图片 %s 的定义丢失时也能修复同址残行', raw => {
    const old = '> ' + raw + '\n\n[fig]: ' + U1;
    const next = '> [' + U1 + ']';
    expect(findAssetImageBlocks(old)).toMatchObject([{ url: U1 }]);
    for (const mode of ['repair-only', 'restore'] as const) {
      const result = restoreAssetImageLines(old, next, mode);
      expect(result.repaired).toEqual([U1]);
      expect(result.reinserted).toEqual([]);
      expect(result.content).toBe('> ![' + (raw.startsWith('![图]') ? '图' : 'fig') + '](' + U1 + ')');
      expect(restoreAssetImageLines(old, result.content, mode).content).toBe(result.content);
    }
  });

  it('增强删除引用式图片时还原可独立渲染的图片，增量写作仍允许删图', () => {
    const old = '导语。\n\n![标题][fig]\n\n[fig]: ' + U1;
    const next = '导语。\n\n[fig]: ' + U1;
    expect(restoreAssetImageLines(old, next, 'repair-only').content).toBe(next);
    expect(restoreAssetImageLines(old, next)).toEqual({
      content: '导语。\n\n![标题](' + U1 + ')\n\n[fig]: ' + U1, repaired: [], reinserted: [U1],
    });
  });

  it.each([true, false])('同址只缺一幅图，裸路径优先于缺感叹号的链接，链接在前为 %s', linkFirst => {
    const image = '![图](' + U1 + ')';
    const link = image.slice(1);
    const path = '[' + U1 + ']';
    const next = (linkFirst ? [link, path] : [path, link]).join('\n\n');
    for (const mode of ['repair-only', 'restore'] as const) {
      const result = restoreAssetImageLines(image, next, mode);
      expect(result).toEqual({ content: next.replace(path, image), repaired: [U1], reinserted: [] });
      expect(restoreAssetImageLines(image, result.content, mode).content).toBe(result.content);
    }
  });

  it('同址有两张相同原图时只补剩余一张，保留新稿的有效图注', () => {
    const image = '![图](' + U1 + ')';
    const next = '![改过的标题](' + U1 + ')\n\n[' + U1 + ']\n\n' + image.slice(1);
    const fixed = restoreAssetImageLines(image + '\n\n' + image, next, 'repair-only');
    expect(fixed).toEqual({ content: next.replace('[' + U1 + ']', image), repaired: [U1], reinserted: [] });
  });

  it('同址图注不同时先匹配仍在的那张，不把同名链接变成重复图', () => {
    const a = '![甲](' + U1 + ')';
    const b = '![乙](' + U1 + ')';
    const old = a + '\n\n' + b;
    const withLink = a + '\n\n' + a.slice(1);
    expect(restoreAssetImageLines(old, withLink, 'repair-only').content).toBe(withLink);
    expect(restoreAssetImageLines(old, b).content).toBe(b + '\n\n' + a);
    expect(restoreAssetImageLines(old, b + '\n\n[' + U1 + ']', 'repair-only').content).toBe(b + '\n\n' + a);
  });

  it('增强只删除同行的其中一张时，保留另一张和改过的正文各一次', () => {
    const a = '![甲](' + U1 + ')';
    const b = '![乙](' + U1 + ')';
    const old = '旧文。' + a + ' ![乙][fig]\n\n[fig]: ' + U1;
    const next = '新文。' + a;
    const result = restoreAssetImageLines(old, next);
    expect(result).toEqual({ content: next + '\n\n' + b, repaired: [], reinserted: [U1] });
    expect(restoreAssetImageLines(old, result.content).content).toBe(result.content);
  });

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
  it('候选插入点落在未闭合的围栏中时保留底稿，不记作恢复成功', () => {
    const original = '图片。\n\n![图](' + U1 + ')';
    const result = restoreAssetImageLines(original, '新稿。\n\n~~~text\n示例未结束');
    expect(result).toEqual({ content: original, keptDraft: true, repaired: [], reinserted: [] });
  });

  const question = '> [!quiz] 试题\n> 问题\n>\n> ---\n>\n';
  const definition = '\n\n[fig]: ' + U1;
  const answerImage = '![答案](' + U1 + ')';
  const quiz = question + '> ![答案][fig]\n> 详细解答。' + definition;
  it('新稿题目和图注都变化但没有丢图时保留全部更新', () => {
    const next = quiz.replace('问题', '改写的问题').replace('![答案]', '![新图注]');
    expect(restoreAssetImageLines(quiz, next)).toEqual({ content: next, repaired: [], reinserted: [] });
  });
  it('题干图片被删后仍在原题的分隔符之前，不把分隔符变成标题', () => {
    const original = question.replace('> 问题', '> 问题\n> ![图][fig]') + '> 答案。' + definition;
    const output = question + '> 新的解答。' + definition;
    const result = restoreAssetImageLines(original, output);
    expect(result.content).toContain('> ![图](' + U1 + ')\n>\n> ---\n>\n> 新的解答。');
    expect(result.reinserted).toEqual([U1]);
  });

  it.each(['repair-only', 'restore'] as const)('%s 优先按缺右括号的图片标签配对，题干定位忽略残行', mode => {
    const a = '![甲](' + U1 + ')', b = '![乙](' + U1 + ')';
    const both = a + '\n\n' + b;
    const mixed = '[' + U1 + ']\n\n' + a.slice(0, -1);
    expect(restoreAssetImageLines(both, mixed, mode).content).toBe(b + '\n\n' + a);
    expect(restoreAssetImageLines(both, b.slice(0, -1) + '\n\n' + a.slice(0, -1), mode).content).toBe(b + '\n\n' + a);
    const withImage = question.replace('> 问题', '> 问题\n> ' + a);
    for (const raw of [a.slice(0, -1), '![](' + U1]) {
      const next = withImage.replace(a, raw) + '> 新答案。';
      const fixed = restoreAssetImageLines(withImage + '> 旧答案。', next, mode);
      expect(fixed).toEqual({ content: withImage + '> 新答案。', repaired: [U1], reinserted: [] });
    }
  });

  it.each(['题外', '题干', '另一题'])('同址的%s图修改图注后，仍将整行缺图补在原来的答案区', area => {
    const other = question.replace('问题', '另一题') + '> 另一题的解答。';
    const image = '![' + area + '](' + U1 + ')';
    const newImage = '![新' + area + '](' + U1 + ')';
    const prefix = area === '题外' ? image + '\n\n' : area === '另一题' ? other + '\n> ' + image + '\n\n' : '';
    const target = area === '题干' ? question.replace('> 问题', '> 问题\n> ' + image) : question;
    const original = prefix + target + '> ' + answerImage + '\n> 详细说明。';
    const next = (prefix + target).replace(image, newImage) + '> 更新说明。';
    const result = restoreAssetImageLines(original, next);
    expect(result.content).toContain(newImage);
    expect(result.content).not.toContain(image);
    expect(result.content.split('> ---').at(-1)).toContain(answerImage);
    expect(result.content).toContain('更新说明。');
    expect(result.reinserted).toEqual([U1]);
    expect(restoreAssetImageLines(original, result.content).content).toBe(result.content);
  });

  it.each(['restore', 'repair-only'] as const)('%s 多余裸路径不能占用其他区域的缺图名额', mode => {
    const outside = '![甲](' + U1 + ')', inside = '![乙](' + U1 + ')', raw = '[' + U1 + ']';
    for (const surplus of ['题外', '答案']) {
      for (const reverse of [true, false]) {
        const build = (body: string, answer: string) => {
          const sections = [body, question + '> ' + answer];
          return (reverse ? sections.reverse() : sections).join('\n\n');
        };
        const original = build(outside, inside);
        const draft = surplus === '题外'
          ? build(raw + '\n\n' + raw, inside.slice(1))
          : build(outside.slice(1), raw + '\n> ' + raw);
        const content = surplus === '题外'
          ? build(outside + '\n\n' + raw, inside)
          : build(outside, inside + '\n> ' + raw);
        const result = restoreAssetImageLines(original, draft, mode);
        expect(result).toEqual({ content, repaired: [U1, U1], reinserted: [] });
        expect(restoreAssetImageLines(original, result.content, mode)).toEqual({ content, repaired: [], reinserted: [] });
      }
    }
  });

  it.each(['repair-only', 'restore'] as const)('%s 同址的独立图、题干图和答案图各归其位', mode => {
    const residual = '[' + U1 + ']';
    for (const labels of [['相同', '相同', '相同'], ['文外', '题干', '答案']]) {
      const [outside, intro, answer] = labels.map(label => '![' + label + '](' + U1 + ')');
      const inside = (q: string, a: string) => question.replace('> 问题', '> 问题\n> ' + q) + '> ' + a;
      const original = outside + '\n\n' + inside(intro, answer);
      const next = inside(residual, residual) + '\n\n' + residual;
      const result = restoreAssetImageLines(original, next, mode);
      expect(result.content).toBe(inside(intro, answer) + '\n\n' + outside);
      expect(result.repaired).toEqual([U1, U1, U1]);
      expect(restoreAssetImageLines(original, result.content, mode).content).toBe(result.content);
    }
  });
  it.each(['![答案][fig]', answerImage, '旧说明 ' + answerImage])('缺失的答案图 %s 只插回对应题目的答案区', image => {
    const other = question.replace('问题', '另一题') + '> 另一题的解答。';
    const before = question + '> ' + image + '\n> 详细解答。' + definition;
    const output = other + '\n\n' + question + '> 更新的解答。' + definition;
    const result = restoreAssetImageLines(before, output);
    expect(result.reinserted).toEqual([U1]);
    expect(result.content).toContain(other + '\n\n');
    expect(result.content).toContain('> 更新的解答。');
    expect(result.content).not.toContain('旧说明');
    const answer = result.content.split('> 问题\n>\n> ---\n')[1].split('\n\n')[0];
    expect(answer).toContain('> ' + answerImage);
    expect(restoreAssetImageLines(before, result.content).content).toBe(result.content);
    expect(restoreAssetImageLines(before, output, 'repair-only').content).toBe(output);
  });

  it('答案区外的同址残行不能占用隐藏图片，保留题外已经更新的文字', () => {
    const next = '导语。\n\n[' + U1 + ']\n\n' + question + '> 说明。' + definition;
    const result = restoreAssetImageLines(quiz, next);
    expect(result.content).toContain('导语。\n\n[' + U1 + ']\n\n> [!quiz]');
    expect(result.content.split('> ---\n')[1].split('\n\n')[0]).toContain('> ' + answerImage);
    expect(restoreAssetImageLines(quiz, next, 'repair-only').content).toBe(next);
  });

  it.each(['题目已被删除。', '> [!quiz] 试题\n> 问题\n> 没有分隔符。',
    question + '> 甲\n\n' + question + '> 乙'])('无法唯一定位原题时保留原稿，不能在文末公开答案图 %s', output => {
    expect(restoreAssetImageLines(quiz, output)).toMatchObject({ content: quiz, keptDraft: true });
    expect(restoreAssetImageLines(quiz, output, 'repair-only').content).toBe(output);
  });

  it.each([
    '旧说明。图片',
    '图片旁的旧说明。',
    '旧说明。图片<br>',
    '图片<br>旧说明。',
    '图片<br>旧说明。<br>',
    '| 材料 | 图 |\n| --- | --- |\n| 旧数据 | 图片 |',
    '- 旧清单 图片',
    '> 旧引用 图片',
  ])('还原内嵌图只补图片，不把旧正文或表格数据带回新稿 %s', fragment => {
    const image = '![图](' + U1 + ')';
    const other = fragment.replace('图片', image);
    for (const kept of [true, false]) {
      const prefix = kept ? image + '\n\n' : '';
      const original = prefix + other;
      const next = prefix + '新说明。';
      const result = restoreAssetImageLines(original, next);
      expect(result.content).toContain('新说明。');
      expect(result.content).not.toContain('旧');
      expect(result.content).not.toContain('|');
      expect(findAssetImageBlocks(result.content)).toHaveLength(kept ? 2 : 1);
      expect(result.reinserted).toEqual([U1]);
      expect(restoreAssetImageLines(original, result.content).content).toBe(result.content);
      expect(restoreAssetImageLines(original, next, 'repair-only').content).toBe(next);
    }
  });

  it.each([
    ['新正文。', '[^1]: ', false],
    ['新正文。', '[^1]: 参考。\n\n    ', false],
    ['新正文。', '[^2]: 见注[^1]。\n\n[^1]: ', false],
    ['新正文。', '[^2]: 见注[^1]。\n\n[^1]: 循环[^2]。\n\n    ', false],
    ['材料 | 原因\n---|---\n甲 | 乙 | 见注[^1]', '[^1]: ', false],
    ['新正文[^1]。', '[^1]: ', true],
    ['新正文[^1]。', '[^1]: 参考。\n\n    ', true],
    ['新正文[^2]。', '[^1]: ', true, '\n\n[^2]: 见注[^1]。'],
    ['新正文[^2]。', '[^2]: 见注[^1]。\n\n[^1]: 循环[^2]。\n\n    ', true],
  ] as const)('只认正文直接或间接引用的脚注图片，正文 %s，定义 %s', (intro, note, used, suffix?: string) => {
    const image = '![图](' + U1 + ')';
    const original = '原文。\n\n' + image;
    const next = intro + '\n\n' + note + '[' + U1 + ']' + (suffix ?? '');
    const intact = next.replace('[' + U1 + ']', image);
    expect(findAssetImageBlocks(intact)).toHaveLength(used ? 1 : 0);
    if (!used) expect(restoreAssetImageLines(intact, '更新稿。').content).toBe('更新稿。');
    expect(restoreAssetImageLines(original, next, 'repair-only').content).toBe(used ? intact : next);
    for (const draft of [next, intact]) {
      const result = restoreAssetImageLines(original, draft);
      if (used) expect(result.content).toBe(intact);
      else expect(result.content).toBe(draft + '\n\n' + image);
      expect(result.repaired).toEqual(used && draft === next ? [U1] : []);
      expect(result.reinserted).toEqual(used ? [] : [U1]);
      expect(findAssetImageBlocks(result.content)).toHaveLength(1);
      expect(restoreAssetImageLines(original, result.content).content).toBe(result.content);
    }
  });

  it('正文可引用未展示脚注内的全局图片定义，重复脚注只取第一条', () => {
    const linked = '正文。\n\n![图][a]\n\n[^1]: 来源。\n\n    [a]: ' + U1;
    expect(findAssetImageBlocks(linked)).toMatchObject([{ url: U1 }]);
    const duplicate = '说明[^1]。\n\n[^1]: 先出现的注释。\n\n[^1]: ![图](' + U1 + ')';
    expect(findAssetImageBlocks(duplicate)).toHaveLength(0);
  });

  it.each(['![图](' + U1 + ')', '![图][a]'])('GFM 表头列数以外的 %s 不算作可见图片', image => {
    const heading = '| 组 | 图 |\n| --- | --- |\n';
    const suffix = image.endsWith('[a]') ? '\n\n[a]: ' + U1 : '';
    const original = heading + '| 甲 | ' + image + ' |' + suffix;
    const table = heading + '| 甲 | 新数据 | ' + image + ' |';
    const next = table + suffix;
    expect(findAssetImageBlocks(original)).toHaveLength(1);
    expect(findAssetImageBlocks(next)).toHaveLength(0);
    expect(restoreAssetImageLines(original, next, 'repair-only').content).toBe(next);
    const restored = restoreAssetImageLines(original, next);
    expect(restored.content).toBe(table + '\n\n![图](' + U1 + ')' + suffix);
    expect(restored.reinserted).toEqual([U1]);
    expect(findAssetImageBlocks(restored.content)).toHaveLength(1);
    expect(restoreAssetImageLines(original, restored.content).content).toBe(restored.content);
  });

  it.each(['<br>', ' <!-- 注释 -->', '<span>图示</span>'])('行内 HTML 不会遮住同一行解析出的真实图片 %s', suffix => {
    const source = '导语。\n\n![图](' + U1 + ')' + suffix;
    expect(findAssetImageBlocks(source)).toMatchObject([{ url: U1 }]);
    const restored = restoreAssetImageLines(source, '导语。');
    expect(restored).toEqual({ content: source, repaired: [], reinserted: [U1] });
    expect(restoreAssetImageLines(source, restored.content).content).toBe(source);
    expect(findAssetImageBlocks('<!--\n![图](' + U1 + ')\n-->')).toEqual([]);
  });

  const list = '- ~~~md\n  内容\n  ~~~\n\n';
  const article = '前文。\n\n' + IMG1 + '\n\n后文。';

  it('增强稿删除列表围栏后的图片时仍能还原', () => {
    expect(restoreAssetImageLines(list + article, list + '前文。\n\n后文。')).toEqual({
      content: list + article, repaired: [], reinserted: [U1],
    });
  });

  it('增强稿增加列表围栏或换成引用式图片时，完好图片不重复插入', () => {
    for (const next of [list + article, '![新图注][fig]\n\n[fig]: ' + U1]) {
      expect(restoreAssetImageLines(article, next)).toEqual({ content: next, repaired: [], reinserted: [] });
    }
  });

  it('增强稿只删了图片时，旧的同名下载链接不能被恢复的图片覆盖', () => {
    const link = IMG1.slice(3);
    const draft = article + '\n\n' + link;
    expect(restoreAssetImageLines(draft, '前文。\n\n后文。\n\n' + link)).toEqual({
      content: draft, repaired: [], reinserted: [U1],
    });
  });

  it('代码、表格和引用链接里的同址字符串不会占用还原位置', () => {
    for (const example of ['- ~~~md\n  [' + U1 + ']\n  ~~~', '图 | 说明\n--- | ---\n[' + U1 + ']',
      '请看\n[' + U1 + ']\n\n[' + U1 + ']: https://example.org']) {
      const next = example + '\n\n前文。\n\n后文。';
      expect(restoreAssetImageLines(article, next), example).toEqual({
        content: example + '\n\n' + article, repaired: [], reinserted: [U1],
      });
    }
  });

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
  it.each([
    ['表格', '| A | B |\n| --- | --- |\n| 1 | x |', '\n| 2 | y<br>zz |'],
    ['自测答案', '> [!quiz] 试算\n> 一加一等于几？\n>\n> ---\n>\n> 列式计算。', '\n> 答案是二。<br>留作练习。'],
    ['多段列表', '- 条件。', '\n\n  继续说明。\n- 第二项。'],
    ['引用中的代码', '> 例子。', '\n> ~~~text\n> 代码。\n> ~~~\n> 解释。'],
    ['软换行', '说明。', '\n新的文字。<span>补充</span>'],
  ])('补回图片放在定位行所在的完整区块之后，保留扩展的%s', (_, anchor, extra) => {
    const before = anchor + '\n\n' + IMG + '\n\n下一段。';
    const next = anchor + extra + '\n\n下一段。';
    const result = restoreAssetImageLines(before, next);
    expect(result).toEqual({ content: anchor + extra + '\n\n' + IMG + '\n\n下一段。', repaired: [], reinserted: [U1] });
    expect(restoreAssetImageLines(before, result.content).content).toBe(result.content);
    expect(restoreAssetImageLines(before, next, 'repair-only').content).toBe(next);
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
  it.each(['restore', 'repair-only'] as const)('%s 替换残行只改图片，沿用新稿的引用、缩进和行尾', mode => {
    const quiz = '> [!quiz] 测\n> 问题\n>\n> ---\n>\n> [' + U1 + ']\n> 答案。';
    for (const original of [IMG, '![图][ref]\n\n[ref]: ' + U1, '> ' + IMG]) {
      for (const next of [quiz, quiz.replaceAll('\n', '\r\n'), '> > [' + U1 + ']  ', '  [' + U1 + ']', '[' + U1 + ']']) {
        const content = next.replace('[' + U1 + ']', IMG);
        const result = restoreAssetImageLines(original, next, mode);
        expect(result, original + '\n' + next).toEqual({ content, repaired: [U1], reinserted: [] });
        expect(restoreAssetImageLines(original, result.content, mode).content).toBe(content);
      }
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
