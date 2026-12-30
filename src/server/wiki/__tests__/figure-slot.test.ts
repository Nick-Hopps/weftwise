import { describe, it, expect } from 'vitest';
import {
  FIGURE_SPEC_MAX_CHARS,
  degradeAllFigureSlots,
  parseFigureSlots,
  renderFigureFallback,
  renderFigureImage,
  replaceFigureSlots,
} from '../figure-slot';
import { findBareCalloutViolations } from '../bare-callout';
import { unified } from 'unified';
import remarkParse from 'remark-parse';

const SLOT = [
  '```figure',
  'caption: 八度形状：跨两弦加两品',
  'why: 三个位置的相对关系要同时看到',
  'fallback: 从第六弦到第四弦，品位增加两品。',
  'aspect: 16:9',
  '---',
  '- 一张横向的吉他指板示意图，显示 1–8 品。',
  '- 三个实心圆点，圆点内写「C」。',
  '```',
].join('\n');

const PAGE = ['---', 'title: 指板', '---', '', '第一段。', '', SLOT, '', '第二段。', ''].join('\n');

describe('parseFigureSlots', () => {
  it('解析图注、理由、宽高比与逐项规格', () => {
    const [slot, ...rest] = parseFigureSlots(PAGE);
    expect(rest).toHaveLength(0);
    expect(slot.caption).toBe('八度形状：跨两弦加两品');
    expect(slot.why).toBe('三个位置的相对关系要同时看到');
    expect(slot.fallback).toBe('从第六弦到第四弦，品位增加两品。');
    expect(slot.aspect).toBe('16:9');
    expect(slot.items).toEqual(['一张横向的吉他指板示意图，显示 1–8 品。', '三个实心圆点，圆点内写「C」。']);
    expect(slot.problems).toEqual([]);
    expect(PAGE.slice(slot.start, slot.end)).toBe(SLOT);
  });

  it('一页多个图位按出现顺序返回', () => {
    const second = SLOT.replace('八度形状：跨两弦加两品', '第二张图');
    const slots = parseFigureSlots(`${SLOT}\n\n中间一段。\n\n${second}\n`);
    expect(slots.map((s) => s.caption)).toEqual(['八度形状：跨两弦加两品', '第二张图']);
  });

  it('宽高比缺省为 undefined，非法取值被忽略', () => {
    const noAspect = SLOT.replace('aspect: 16:9\n', '');
    expect(parseFigureSlots(noAspect)[0].aspect).toBeUndefined();
    const bad = SLOT.replace('aspect: 16:9', 'aspect: 21:9');
    const slot = parseFigureSlots(bad)[0];
    expect(slot.aspect).toBeUndefined();
    expect(slot.problems).toEqual([]);
  });

  it('style 只认 diagram / illustration，缺省或非法为 undefined', () => {
    const withStyle = (value: string) => SLOT.replace('aspect: 16:9', `style: ${value}\naspect: 16:9`);
    expect(parseFigureSlots(SLOT)[0].style).toBeUndefined();
    expect(parseFigureSlots(withStyle('illustration'))[0].style).toBe('illustration');
    expect(parseFigureSlots(withStyle('diagram'))[0].style).toBe('diagram');
    expect(parseFigureSlots(withStyle('Illustration'))[0].style).toBe('illustration');
    const bad = parseFigureSlots(withStyle('photo'))[0];
    expect(bad.style).toBeUndefined();
    expect(bad.problems).toEqual([]);
    expect(bad.aspect).toBe('16:9');
  });

  it('接受全角冒号与有序列表', () => {
    const md = ['```figure', 'caption：时间轴', 'why：顺序要一眼看到', '---', '1. 第一条。', '2. 第二条。', '```'].join('\n');
    const slot = parseFigureSlots(md)[0];
    expect(slot.caption).toBe('时间轴');
    expect(slot.items).toEqual(['第一条。', '第二条。']);
  });

  it('条目的续行并入上一条', () => {
    const md = ['```figure', 'caption: 图', '---', '- 第一条，', '  接着说完。', '- 第二条。', '```'].join('\n');
    expect(parseFigureSlots(md)[0].items).toEqual(['第一条， 接着说完。', '第二条。']);
  });

  it('只认顶层的 figure 围栏块', () => {
    const md = ['> ```figure', '> caption: 引用块里的', '> ---', '> - 条目', '> ```', '', '```text', 'caption: 不是图位', '```', '', '```mermaid', 'graph TD', '```'].join('\n');
    expect(parseFigureSlots(md)).toEqual([]);
  });

  it.each([
    ['缺图注', ['```figure', 'why: 理由', '---', '- 条目', '```'].join('\n'), 'missing-caption'],
    ['没有条目', ['```figure', 'caption: 图', '---', '```'].join('\n'), 'no-items'],
    ['规格过长', ['```figure', 'caption: 图', '---', `- ${'长'.repeat(FIGURE_SPEC_MAX_CHARS + 1)}`, '```'].join('\n'), 'spec-too-long'],
  ])('残缺图位不抛错，只记问题：%s', (_name, md, problem) => {
    const slots = parseFigureSlots(md);
    expect(slots).toHaveLength(1);
    expect(slots[0].problems).toContain(problem);
  });

  it('没有 --- 分隔线时仍能分出头部与条目', () => {
    const md = ['```figure', 'caption: 图', '- 第一条。', '- 第二条。', '```'].join('\n');
    const slot = parseFigureSlots(md)[0];
    expect(slot.caption).toBe('图');
    expect(slot.items).toEqual(['第一条。', '第二条。']);
  });
});

describe('两种替换形态', () => {
  const slot = parseFigureSlots(SLOT)[0];

  it('带图形态：标题与 alt 都用图注', () => {
    expect(renderFigureImage(slot, '/api/assets/music/abc.png')).toBe(
      ['> [!diagram] 📊 八度形状：跨两弦加两品', '> ![八度形状：跨两弦加两品](/api/assets/music/abc.png)'].join('\n'),
    );
  });

  it('alt 里的方括号与换行被转义', () => {
    const odd = { ...slot, caption: '区间 [0, 8] 的\n指板' };
    const out = renderFigureImage(odd, '/x.png');
    expect(out).toContain('![区间 [0, 8\\] 的 指板](/x.png)');
    expect(out.split('\n')[0]).toBe('> [!diagram] 📊 区间 [0, 8] 的 指板');
  });

  it('无图时移除专供图片的标题，独立说明只出现一次，原文不动', () => {
    const body = SLOT.replace(/^caption:.*$/m, 'caption: 六个箭头标出对应层。')
      .replace(/^fallback:.*$/m, 'fallback: 每组取第二层。');
    expect(degradeAllFigureSlots('段首。\n\n' + body + '\n\n段尾。')).toEqual({
      content: '段首。\n\n> [!diagram] 📊\n> 每组取第二层。\n\n段尾。',
      degraded: 1,
    });
    expect(renderFigureFallback({ caption: '保留旧图注', fallback: '  ' })).toBe('> [!diagram] 📊 保留旧图注');
  });

  it('文字说明形态：只展示独立解释，不外泄画图指令或理由', () => {
    const out = renderFigureFallback(slot);
    expect(out).toBe(
      ['> [!diagram] 📊', '> 从第六弦到第四弦，品位增加两品。'].join('\n'),
    );
    expect(out).not.toContain('三个位置的相对关系');
  });

  it('旧图位缺说明时仅留图注，成功图片不重复回退文字', () => {
    const old = SLOT.replace(/^fallback:.*$/m, '');
    expect(degradeAllFigureSlots(old).content).toBe('> [!diagram] 📊 八度形状：跨两弦加两品');
    expect(renderFigureImage(slot, '/ok.webp')).not.toContain('从第六弦');
    const noTitle = SLOT.replace(/^caption:.*$/m, '');
    expect(degradeAllFigureSlots(noTitle).content).toContain('> 从第六弦');
    expect(degradeAllFigureSlots(noTitle).content).not.toContain('圆点');
  });

  it('两种形态都是合法的 callout', () => {
    for (const block of [renderFigureImage(slot, '/x.png'), renderFigureFallback(slot)]) {
      expect(findBareCalloutViolations(`前文。\n\n${block}\n\n后文。\n`)).toEqual([]);
      expect(block.split('\n').every((line) => line.startsWith('>'))).toBe(true);
    }
  });

  it('残缺图位的文字说明：有多少保留多少', () => {
    const noCaption = parseFigureSlots(['```figure', '---', '- 只有条目', '```'].join('\n'))[0];
    expect(renderFigureFallback(noCaption)).toBe('');
    const onlyCaption = parseFigureSlots(['```figure', 'caption: 只有图注', '```'].join('\n'))[0];
    expect(renderFigureFallback(onlyCaption)).toBe('> [!diagram] 📊 只有图注');
    const empty = parseFigureSlots(['```figure', '```'].join('\n'))[0];
    expect(renderFigureFallback(empty)).toBe('');
  });
});

describe('替换后的块边界（评审 I-1 / I-4）', () => {
  const tree = (md: string) => unified().use(remarkParse).parse(md).children.map((n) => n.type);

  it('图位紧贴前后正文（没有空行）时，替换后正文不会被并进 callout', () => {
    const md = `前一段。\n${SLOT}\n后一段。`;
    const [slot] = parseFigureSlots(md);
    for (const text of [renderFigureFallback(slot), renderFigureImage(slot, '/u.webp')]) {
      const out = replaceFigureSlots(md, [{ slot, text }]);
      expect(tree(out)).toEqual(['paragraph', 'blockquote', 'paragraph']);
      expect(out).toContain('前一段。');
      expect(out).toContain('后一段。');
    }
  });

  it('已有空行时不重复补空行', () => {
    const md = `前一段。\n\n${SLOT}\n\n后一段。`;
    const [slot] = parseFigureSlots(md);
    expect(replaceFigureSlots(md, [{ slot, text: 'X' }])).toBe('前一段。\n\nX\n\n后一段。');
  });

  it('未闭合的 figure 围栏：标为残缺，不把后面的正文当规格', () => {
    const md = ['```figure', 'caption: 图', '---', '- a', '', '## 标题', '', '更多正文。'].join('\n');
    const [slot] = parseFigureSlots(md);
    expect(slot.problems).toContain('unclosed');
  });

  it('未闭合围栏退化时保留原文（只把语言标记换掉），不压平后面的标题与正文，也不会再被识别为图位', () => {
    const md = ['前文。', '', '```figure', 'caption: 图', '---', '- a', '', '## 标题', '', '更多正文。'].join('\n');
    const { content, degraded } = degradeAllFigureSlots(md);
    expect(degraded).toBe(1);
    expect(content).toBe(md.replace('```figure', '```text'));
    expect(parseFigureSlots(content)).toEqual([]);
  });
});

describe('replaceFigureSlots / degradeAllFigureSlots', () => {
  it('只替换图位，其余内容逐字节不变', () => {
    const [slot] = parseFigureSlots(PAGE);
    const out = replaceFigureSlots(PAGE, [{ slot, text: 'REPLACED' }]);
    expect(out).toBe(PAGE.replace(SLOT, 'REPLACED'));
  });

  it('多个图位各自替换，未给替换文本的保持原样', () => {
    const second = SLOT.replace('八度形状：跨两弦加两品', '第二张图');
    const md = `前。\n\n${SLOT}\n\n中。\n\n${second}\n\n后。\n`;
    const [a, b] = parseFigureSlots(md);
    expect(replaceFigureSlots(md, [{ slot: b, text: 'B' }])).toBe(`前。\n\n${SLOT}\n\n中。\n\nB\n\n后。\n`);
    expect(replaceFigureSlots(md, [{ slot: a, text: 'A' }, { slot: b, text: 'B' }])).toBe('前。\n\nA\n\n中。\n\nB\n\n后。\n');
  });

  it('degradeAllFigureSlots 把所有图位换成文字说明并报告数量', () => {
    const { content, degraded } = degradeAllFigureSlots(PAGE);
    expect(degraded).toBe(1);
    expect(content).not.toContain('```figure');
    expect(content).toContain('> [!diagram] 📊\n> 从第六弦到第四弦，品位增加两品。');
    expect(content).not.toContain('八度形状：跨两弦加两品');
    expect(parseFigureSlots(content)).toEqual([]);
  });

  it('没有图位时内容逐字节不变', () => {
    const md = '# 标题\n\n正文。\n\n```ts\nconst a = 1;\n```\n';
    expect(degradeAllFigureSlots(md)).toEqual({ content: md, degraded: 0 });
  });
});
