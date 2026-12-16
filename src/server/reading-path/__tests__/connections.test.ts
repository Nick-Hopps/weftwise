import { describe, expect, it } from 'vitest';
import { readingConnections } from '../connections';

const pages = ['unit', 'start', 'intro', 'worked', 'old', 'meta', 'task'].map(slug => ({
  slug, title: slug === 'unit' ? '单位' : slug, tags: slug === 'meta' ? ['meta'] : [],
}));
const links = (body: string, order: string[] = [], slug = 'start') => readingConnections({
  slug, body, order, pages, subjectSlug: 'study',
  titleToSlug: new Map([['单位', 'unit'], ['alias', 'intro']]),
});

describe('阅读入口只显示有依据的关系', () => {
  it('明确标题只提升正文首行开头的链接，兼容中英文与别名、同主题前缀', () => {
    const block = [
      '> [!background] 先修', '> [[单位#一|复习]] 先看单位，另见 [[old]]。', '',
      '> [!background] Applications', '> [[study:worked]] 验算。', '',
      '> [!background] Prerequisites', '> [[Alias]]', '',
      '> [!background] 应用', '> [[task]]', '',
      '普通段落 [[outside]]',
    ].join('\r\n');
    expect(links(block)).toEqual({
      prerequisites: [{ slug: 'unit', title: '单位' }, { slug: 'intro', title: 'intro' }],
      background: [{ slug: 'old', title: 'old' }],
      applications: [{ slug: 'worked', title: 'worked' }, { slug: 'task', title: 'task' }],
    });
  });

  it.each(['', '  ', '\\'])('首行支持软硬换行，后续行或段落不能挤掉下一篇 %s', suffix => {
    const result = links('> [!background] 先修' + suffix + '\n> [[unit]]\n> [[task]]\n>\n> [[old]]', ['start', 'old']);
    expect(result.prerequisites.map(p => p.slug)).toEqual(['unit']);
    expect(result.background).toEqual([]);
    expect(result.next?.slug).toBe('old');
  });

  it('别名里的字符实体不影响标注位置', () => {
    const result = links('> [!background] 先修\n> [[unit|AT&amp;T]]');
    expect(result.prerequisites.map(p => p.slug)).toEqual(['unit']);
  });

  it('同目标冲突回到背景，旧标题、否定措辞均不推断先修', () => {
    const result = links([
      '> [!background] 🔗 前置/背景\n> 见 [[单位]]、[[old]]。', '> [!background] 先修\n> [[intro]]',
      '> [!background] 应用\n> [[intro]]', '> [!background] 先修\n> 无须 [[worked]]。',
    ].join('\n\n'));
    expect(result.prerequisites).toEqual([]);
    expect(result.applications).toEqual([]);
    expect(result.background.map(p => p.slug)).toEqual(['unit', 'old', 'intro', 'worked']);
  });

  it('排除代码、普通链接、嵌套引用、其他主题、元页、当前页及缺页', () => {
    expect(links([
      '~~~text\n> [!background] 先修\n> [[unit]]\n~~~',
      '> [!background] 先修\n> `[[old]]` [[other:intro]] [[missing]] [[meta]] [[start]]',
      '> > [!background] 应用\n> > [[worked]]', '> [!pitfall] 先修\n> [[task]]', '[[unit]]',
    ].join('\n\n'))).toEqual({ prerequisites: [], background: [], applications: [] });
  });

  it('只从真实清单给出相邻建议，去掉重复、失效、元页；不把建议叫应用', () => {
    expect(links('', ['start', 'deleted', 'meta', 'start', 'unit']).next?.slug).toBe('unit');
    expect(links('', ['old', 'unit']).next).toBeUndefined();
    expect(links('', ['old', 'start']).next).toBeUndefined();
    expect(links('> [!background] 应用\n> [[task]]', ['start', 'task']).next?.slug).toBe('task');
    expect(links('', ['intro', 'start', 'task']).previous?.slug).toBe('intro');
    expect(links('', ['meta', 'task'], 'meta').next).toBeUndefined();
  });
});
