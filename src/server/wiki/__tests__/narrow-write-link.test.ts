import { describe, expect, it } from 'vitest';
import type { LinkEnsureInput } from '@/lib/contracts';
import { buildLinkEnsureEdit } from '../narrow-write';

function edit(body: string, input: Omit<LinkEnsureInput, 'sourceSlug'>): string {
  const planned = buildLinkEnsureEdit(body, { sourceSlug: 'source', ...input }, 'general');
  return body.replace(planned.oldString, planned.newString);
}

describe('buildLinkEnsureEdit link', () => {
  it('oldString 唯一且可带上下文；displayText 只包装既有唯一子串', () => {
    const body = 'Read the Eigenvalue article today.';
    expect(edit(body, {
      mode: 'link', targetSlug: 'eigenvalue',
      oldString: 'the Eigenvalue article', displayText: ' Eigenvalue ',
    })).toBe('Read the [[eigenvalue|Eigenvalue]] article today.');
    expect(edit('A natural anchor here.', {
      mode: 'link', targetSlug: 'target', oldString: 'natural anchor',
    })).toBe('A [[target|natural anchor]] here.');
  });

  it('拒绝 oldString 多处命中与 displayText 在 oldString 内多处命中', () => {
    expect(() => edit('anchor and anchor', {
      mode: 'link', targetSlug: 'target', oldString: 'anchor',
    })).toThrow(/matches 2 locations/i);
    expect(() => edit('anchor anchor', {
      mode: 'link', targetSlug: 'target', oldString: 'anchor anchor', displayText: 'anchor',
    })).toThrow(/displayText.*2 locations/i);
  });

  it.each([
    ['fenced code', '```md\nanchor\n```'],
    ['inline code', 'Use `anchor` here.'],
    ['existing wikilink', 'Use [[old-page|anchor]] here.'],
    ['Markdown link', 'Use [anchor](https://example.com) here.'],
    ['Markdown image', 'Use ![anchor](image.png) here.'],
  ])('拒绝 %s 内的自然锚点', (_label, body) => {
    expect(() => edit(body, {
      mode: 'link', targetSlug: 'target', oldString: 'anchor',
    })).toThrow(/visible prose|anchor context/i);
  });

  it.each([
    ['双右方括号', 'label]]tail'],
    ['双左方括号', 'label[[tail'],
    ['单左方括号', 'label[tail'],
    ['单右方括号', 'label]tail'],
  // 这些输入此前由 `assertCompleteStableWikiLink` 兜底（报「构不成完整 token」），
  // 现在被更早、更具体的锚点字符检查拦下：仍然拒绝，只是理由明确到"哪个字符、该怎么改"。
  // 旧那道防线没有失效，仍守着 trim 差异那类构造失败——见下方「首尾空格」用例。
  ])('拒绝会破坏 wikilink token 完整性的 %s displayText', (_label, anchor) => {
    expect(() => edit(`Before ${anchor} after.`, {
      mode: 'link', targetSlug: 'target', oldString: anchor, displayText: anchor,
    })).toThrow(/must not contain/i);
  });

  it('默认锚点同样拒绝破坏 token 的方括号，但保留普通圆括号文本', () => {
    expect(() => edit('Before raw]]anchor after.', {
      mode: 'link', targetSlug: 'target', oldString: 'raw]]anchor',
    })).toThrow(/must not contain/i);
    expect(edit('Call function(arg) now.', {
      mode: 'link', targetSlug: 'target', oldString: 'function(arg)',
    })).toBe('Call [[target|function(arg)]] now.');
  });

  it('首尾空格的默认锚点仍由 assertCompleteStableWikiLink 拦下（该防线未成死代码）', () => {
    // displayText 未传时锚点是**未 trim** 的 oldString，构造出的 `[[target| foo ]]`
    // 解析回来别名被 trim 成 `foo`，与写入的显示文本不一致。
    expect(() => edit('Before  foo  after.', {
      mode: 'link', targetSlug: 'target', oldString: ' foo ',
    })).toThrow(/complete stable wikilink/i);
  });

  it.each([
    ['命名实体', '&amp;', 'amp'],
    ['十进制实体', '&#38;', '38'],
    ['十六进制实体', '&#x26;', 'x26'],
  ])('拒绝把 CommonMark %s 的源码片段当作可见锚点', (_label, source, anchor) => {
    expect(() => edit(`Before ${source} after.`, {
      mode: 'link', targetSlug: 'target', oldString: source, displayText: anchor,
    })).toThrow(/character reference|source escape/i);
  });

  it('拒绝与反斜杠转义重叠的锚点，但同 text node 的普通文字仍可 link', () => {
    expect(() => edit('Use \\* marker.', {
      mode: 'link', targetSlug: 'target', oldString: '\\*', displayText: '*',
    })).toThrow(/backslash escape|source escape/i);
    expect(edit('Use &amp; and ordinary.', {
      mode: 'link', targetSlug: 'target', oldString: '&amp; and ordinary',
      displayText: 'ordinary',
    })).toBe('Use &amp; and [[target|ordinary]].');
  });
});

describe('buildLinkEnsureEdit unlink/retarget', () => {
  it('unlink 拒绝跨越 token 起点的反斜杠转义', () => {
    expect(() => edit('\\[[old]]', {
      mode: 'unlink', targetSlug: 'old', oldString: '[[old]]',
    })).toThrow(/source escape|token start|token boundary/i);
  });

  it('unlink 不误伤 token 内合法 alias 的 entity/escape', () => {
    expect(edit('See [[old|A &amp; escaped \\* marker]].', {
      mode: 'unlink', targetSlug: 'old',
      oldString: '[[old|A &amp; escaped \\* marker]]',
    })).toBe('See A &amp; escaped \\* marker.');
  });

  it('unlink 允许 broken target，校验旧 token target，并保留上下文与显示文本', () => {
    const body = 'Before [[missing-page|Missing Page]] after.';
    expect(edit(body, {
      mode: 'unlink', targetSlug: 'missing-page',
      oldString: 'Before [[missing-page|Missing Page]] after.',
      displayText: ' Missing Page ',
    })).toBe('Before Missing Page after.');
    expect(() => edit(body, {
      mode: 'unlink', targetSlug: 'other-page', oldString: '[[missing-page|Missing Page]]',
    })).toThrow(/target.*does not match/i);
  });

  it('unlink/retarget 要求 oldString 恰含一个有效 wikilink，displayText 仅作断言', () => {
    expect(() => edit('[[a]] and [[b]]', {
      mode: 'unlink', targetSlug: 'a', oldString: '[[a]] and [[b]]',
    })).toThrow(/exactly one valid wikilink/i);
    expect(() => edit('See [[old-page|Shown]].', {
      mode: 'retarget', targetSlug: 'new-page', oldString: '[[old-page|Shown]]',
      displayText: 'Different',
    })).toThrow(/displayText.*does not match/i);
  });

  it('retarget 生成稳定跨主题 slug token并保留当前显示文本', () => {
    expect(edit('See [[old-page|Shown]] now.', {
      mode: 'retarget', targetSubjectSlug: 'other', targetSlug: 'New Page',
      oldString: 'See [[old-page|Shown]] now.',
    })).toBe('See [[other:new-page|Shown]] now.');
  });

  it('retarget 新旧 token 完全相同时拒绝空操作', () => {
    expect(() => edit('See [[new-page|Shown]].', {
      mode: 'retarget', targetSlug: 'new-page', oldString: '[[new-page|Shown]]',
    })).toThrow(/no actual link change/i);
  });

  it.each([
    ['Markdown link destination', '[site](https://x/[[old]])'],
    ['Markdown image destination', '![site](https://x/[[old]])'],
    ['raw HTML attribute', '<a href="[[old]]">site</a>'],
  ])('拒绝 %s 内 token 的 unlink/retarget', (_label, body) => {
    expect(() => edit(body, {
      mode: 'unlink', targetSlug: 'old', oldString: body,
    })).toThrow(/visible prose|token context/i);
    expect(() => edit(body, {
      mode: 'retarget', targetSlug: 'new', oldString: body,
    })).toThrow(/visible prose|token context/i);
  });
});

/**
 * 锚点约束：`[[目标|锚点]]` 里的锚点应当是一个概念名，不是一句话。
 * spec 见 `docs/specs/2026-09-12-link-ensure-anchor-constraints.md`。
 */
describe('buildLinkEnsureEdit link —— 锚点约束', () => {
  /** 触发本次排查的那条真实锚点：60+ 字符，却一个句末标点都没有。 */
  const REAL_LONG_ANCHOR =
    '它的核心问题看似简单——如何求解形如线性方程组——但由此发展出的向量、矩阵、行列式、特征值等工具';

  it('超长锚点被拒（单靠「不跨句」抓不住它）', () => {
    expect(REAL_LONG_ANCHOR.length).toBeGreaterThan(40);
    expect(/[。！？；.!?;\n]/.test(REAL_LONG_ANCHOR)).toBe(false);
    expect(() => edit(`线性代数里，${REAL_LONG_ANCHOR}，构成了基础。`, {
      mode: 'link', targetSlug: 'linear-equation-systems', oldString: REAL_LONG_ANCHOR,
    })).toThrow(/40|too long|concept name/i);
  });

  it('恰好 40 字符的锚点通过，41 字符被拒（边界）', () => {
    const at40 = '一'.repeat(40);
    const at41 = '一'.repeat(41);
    expect(at40.length).toBe(40);
    expect(edit(`前 ${at40} 后`, {
      mode: 'link', targetSlug: 'target', oldString: at40,
    })).toBe(`前 [[target|${at40}]] 后`);
    expect(() => edit(`前 ${at41} 后`, {
      mode: 'link', targetSlug: 'target', oldString: at41,
    })).toThrow(/40|too long|concept name/i);
  });

  it.each([
    ['中文句号', '他走了。我留下'],
    ['英文句号', 'He left. I stayed'],
    ['问号', '这是什么？那个'],
    ['分号', '前段；后段'],
    ['换行', '第一行\n第二行'],
  ])('跨句锚点被拒：%s（短也不行）', (_label, anchor) => {
    expect(anchor.length).toBeLessThanOrEqual(40);
    expect(() => edit(`前 ${anchor} 后`, {
      mode: 'link', targetSlug: 'target', oldString: anchor,
    })).toThrow(/sentence|句|concept name/i);
  });

  it.each([
    ['Node.js', 'Node.js 运行时'],
    ['小数', '3.14 的近似'],
    ['点分技术名', 'ASP.NET Core'],
    ['缩写后无空格', 'e.g.前置条件'],
  ])('词内英文句点不算跨句：%s', (_label, anchor) => {
    // 判据是「句末」而不是「出现过这个字符」：英文标点后跟空白或位于末尾才算。
    expect(edit(`前 ${anchor} 后`, {
      mode: 'link', targetSlug: 'target', oldString: anchor,
    })).toBe(`前 [[target|${anchor}]] 后`);
  });

  it('锚点以句号结尾算跨句（它把整句的收尾也吞进了链接）', () => {
    expect(() => edit('前 the whole thing. 后', {
      mode: 'link', targetSlug: 'target', oldString: 'the whole thing.',
    })).toThrow(/sentence|句|concept name/i);
  });

  it.each([
    ['左方括号', '向量 [a,b 的范数'],
    ['右方括号', '向量 a,b] 的范数'],
    ['竖线', 'A | B 的关系'],
  ])('会破坏 token 语法的字符被拒：%s', (_label, anchor) => {
    expect(() => edit(`前 ${anchor} 后`, {
      mode: 'link', targetSlug: 'target', oldString: anchor,
    })).toThrow(/bracket|方括号|\[|\||syntax/i);
  });

  it('显式 displayText 同样受约束（不是只管默认锚点）', () => {
    expect(() => edit(`引言：${REAL_LONG_ANCHOR}，收尾。`, {
      mode: 'link',
      targetSlug: 'target',
      oldString: `引言：${REAL_LONG_ANCHOR}，收尾。`,
      displayText: REAL_LONG_ANCHOR,
    })).toThrow(/40|too long|concept name/i);
  });

  it('unlink / retarget 不受锚点约束（存量长别名要能解链与改指）', () => {
    const body = `见 [[old-page|${REAL_LONG_ANCHOR}]] 收尾`;
    expect(edit(body, {
      mode: 'unlink', targetSlug: 'old-page', oldString: body,
    })).toBe(`见 ${REAL_LONG_ANCHOR} 收尾`);
    expect(edit(body, {
      mode: 'retarget', targetSlug: 'new-page', oldString: body,
    })).toBe(`见 [[new-page|${REAL_LONG_ANCHOR}]] 收尾`);
  });
});
