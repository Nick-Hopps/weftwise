import { describe, expect, it } from 'vitest';
import { lintExcerpts, renderLintExcerpts } from '../../llm/prompts/lint-excerpts';
import type { LintResult } from '../../llm/prompts/lint-prompt';
import { validateSemanticFindings } from '../lint-semantic-validation';

const pages = [
  {
    slug: 'source-page',
    title: 'Source Page',
    content: 'The Render Graph schedules GPU work. See [[Other Page]] for context.',
  },
  {
    slug: 'render-graph',
    title: 'Render Graph',
    content: 'A render graph orders rendering passes.',
  },
  {
    slug: 'other-page',
    title: 'Other Page',
    content: 'Frame pacing depends on swap timing.',
  },
];

function findings(...items: LintResult['findings']): LintResult['findings'] {
  return items;
}

describe('validateSemanticFindings', () => {
  it('保留有精确证据且目标页存在的 missing-crossref', () => {
    const result = validateSemanticFindings(findings({
      type: 'missing-crossref',
      severity: 'warning',
      pageSlug: 'source-page',
      targetSlug: 'render-graph',
      evidence: [{ pageSlug: 'source-page', quote: 'The Render Graph schedules GPU work.' }],
      description: 'Render Graph is mentioned without a wikilink.',
      suggestedFix: 'Link the mention to [[Render Graph]].',
    }), pages, 'game-development');

    expect(result).toEqual([expect.objectContaining({
      pageSlug: 'source-page',
      targetSlug: 'render-graph',
    })]);
  });

  it('拒绝 quote 不是页面原文字面片段的 finding', () => {
    const result = validateSemanticFindings(findings({
      type: 'missing-crossref',
      severity: 'warning',
      pageSlug: 'source-page',
      targetSlug: 'render-graph',
      evidence: [{ pageSlug: 'source-page', quote: 'A paraphrase not present in the page.' }],
      description: 'Missing link.',
      suggestedFix: 'Add a link.',
    }), pages, 'game-development');

    expect(result).toEqual([]);
  });

  it('拒绝当前已经存在 wikilink 的 missing-crossref', () => {
    const result = validateSemanticFindings(findings({
      type: 'missing-crossref',
      severity: 'warning',
      pageSlug: 'source-page',
      targetSlug: 'other-page',
      evidence: [{ pageSlug: 'source-page', quote: '[[Other Page]]' }],
      description: 'Other Page is not linked.',
      suggestedFix: 'Add a link.',
    }), pages, 'game-development');

    expect(result).toEqual([]);
  });

  it('把页面历史 alias 解析为 canonical target，避免误报缺链', () => {
    const pagesWithAliasLink = pages.map((page) => page.slug === 'source-page'
      ? { ...page, content: `${page.content} Also see [[Legacy Render Graph]].` }
      : page);
    const result = validateSemanticFindings(findings({
      type: 'missing-crossref',
      severity: 'warning',
      pageSlug: 'source-page',
      targetSlug: 'render-graph',
      evidence: [{ pageSlug: 'source-page', quote: '[[Legacy Render Graph]]' }],
      description: 'Render Graph is mentioned without a wikilink.',
      suggestedFix: 'Add a link.',
    }), pagesWithAliasLink, 'game-development', new Map([
      ['legacy-render-graph', 'render-graph'],
    ]));

    expect(result).toEqual([]);
  });

  it('拒绝目标页已经存在或不足两个独立证据页的 coverage-gap', () => {
    const existingTarget = {
      type: 'coverage-gap',
      severity: 'warning',
      pageSlug: 'source-page',
      targetSlug: 'render-graph',
      evidence: [
        { pageSlug: 'source-page', quote: 'Render Graph' },
        { pageSlug: 'render-graph', quote: 'render graph' },
      ],
      description: 'Render Graph needs a page.',
      suggestedFix: 'Create it.',
    } satisfies LintResult['findings'][number];
    const oneEvidencePage = {
      ...existingTarget,
      targetSlug: 'frame-pacing-guide',
      evidence: [
        { pageSlug: 'other-page', quote: 'Frame pacing' },
        { pageSlug: 'other-page', quote: 'swap timing' },
      ],
    };

    expect(validateSemanticFindings(findings(existingTarget), pages, 'game-development')).toEqual([]);
    expect(validateSemanticFindings(findings(oneEvidencePage), pages, 'game-development')).toEqual([]);
  });

  it('保留有两个独立原文证据页且尚无目标页的 coverage-gap', () => {
    const result = validateSemanticFindings(findings({
      type: 'coverage-gap',
      severity: 'warning',
      pageSlug: 'source-page',
      targetSlug: 'gpu-frame-pacing',
      evidence: [
        { pageSlug: 'source-page', quote: 'GPU work' },
        { pageSlug: 'other-page', quote: 'Frame pacing' },
      ],
      description: 'GPU frame pacing is discussed on multiple pages without its own page.',
      suggestedFix: 'Create a GPU frame pacing page.',
    }), pages, 'game-development');

    expect(result).toEqual([expect.objectContaining({ targetSlug: 'gpu-frame-pacing' })]);
  });

  it('contradiction 必须包含两个不同页面的精确引文', () => {
    const valid = {
      type: 'contradiction',
      severity: 'critical',
      pageSlug: 'source-page',
      targetSlug: null,
      evidence: [
        { pageSlug: 'source-page', quote: 'The Render Graph schedules GPU work.' },
        { pageSlug: 'other-page', quote: 'Frame pacing depends on swap timing.' },
      ],
      description: 'The scheduling claims conflict.',
      suggestedFix: null,
    } satisfies LintResult['findings'][number];

    expect(validateSemanticFindings(findings(valid), pages, 'game-development')).toHaveLength(1);
    expect(validateSemanticFindings(findings({
      ...valid,
      evidence: [
        { pageSlug: 'source-page', quote: 'The Render Graph schedules GPU work.' },
        { pageSlug: 'source-page', quote: 'GPU work' },
      ],
    }), pages, 'game-development')).toEqual([]);
  });
});

describe('只允许引用本批实际送检的连续内容', () => {
  const longPages = [
    { slug: 'source', title: '实验', content: '开头的数值是 −**25%**。未展示的部分。结论在这里。' },
    { slug: 'control', title: '对照', content: '对照增幅为 25%。' },
    { slug: 'absent', title: '第三页', content: '另一批次的文字。' },
  ];
  const range = (i: number, text: string) => {
    const start = longPages[i].content.indexOf(text);
    if (start < 0) throw new Error('测试引用未在原文找到');
    return { start, end: start + text.length };
  };
  const shown = new Map([
    ['source', [range(0, '开头的数值是 −**25%**。'), range(0, '结论在这里。')]],
    ['control', [range(1, '对照增幅为 25%。')]],
  ]);
  const valid = {
    type: 'contradiction', severity: 'warning', pageSlug: 'source', targetSlug: null,
    evidence: [{ pageSlug: 'source', quote: '开头的数值是 −**25%**。' }, { pageSlug: 'control', quote: '对照增幅为 25%。' }],
    description: '两页声称不同。', suggestedFix: null,
  } satisfies LintResult['findings'][number];
  const check = (item: LintResult['findings'][number]) => validateSemanticFindings(
    [item], longPages, 'general', undefined, shown,
  );
  it('接受原页和摘录都可核实的成对证据', () => {
    expect(check(valid)).toHaveLength(1);
  });
  it.each(['未展示的部分。', '25%', '5%', '25%**。未展示的部分。结论在这里。', '25%**。结论在这里。'])(
    '拒绝未展示、跨片或割裂数字的引文 %s', quote => {
      expect(check({ ...valid, evidence: [{ pageSlug: 'source', quote }, valid.evidence[1]] })).toEqual([]);
    });
  it('挂载页必须有证据，引用页和已有的缺链目标都必须在本批，判缺页仍查全部页面', () => {
    expect(check({ ...valid, pageSlug: 'absent' })).toEqual([]);
    expect(check({ ...valid, evidence: [valid.evidence[0], { pageSlug: 'absent', quote: '另一批次的文字。' }] })).toEqual([]);
    expect(check({ ...valid, type: 'coverage-gap', pageSlug: 'absent', targetSlug: 'new-topic' })).toEqual([]);
    expect(check({ ...valid, type: 'missing-crossref', targetSlug: 'absent' })).toEqual([]);
    expect(check({ ...valid, type: 'coverage-gap', targetSlug: 'absent' })).toEqual([]);
  });
});

it.each(['-', '+', '>'])('长段摘录不得把行中的 %s 号变成列表或引用，也不能借用未展示的同值证据', mark => {
  const content = '中'.repeat(5100) + '，此前的变化率为 25%，' + '中'.repeat(5010) + '。' + mark + ' 25% 是本次变化率。';
  const source = { title: '实验', slug: 's', content };
  const control = { title: '对照', slug: 'c', content: '本轮变化率为 −25%。' };
  const shown = lintExcerpts([source, control]);
  const excerpt = renderLintExcerpts(shown.get('s')!, content);
  const check = (quote: string) => validateSemanticFindings(findings({
    type: 'contradiction', severity: 'warning', pageSlug: 's', targetSlug: null,
    evidence: [{ pageSlug: 's', quote }, { pageSlug: 'c', quote: '−25%' }],
    description: '数值不同。', suggestedFix: null,
  }), [source, control], 'general', undefined, shown);
  expect(excerpt).toContain(mark + ' 25% 是本次变化率。');
  expect(excerpt).not.toContain('此前的变化率');
  expect(check('25%')).toEqual([]);
  expect(check(mark + ' 25% 是本次变化率。')).toHaveLength(1);
  expect(excerpt).toContain('。' + mark + ' 25%');
  // 即使选择器将来再次截去前文，原文相同位置的符号仍须独立通过验证。
  shown.set('s', [{ start: content.lastIndexOf(mark + ' 25%'), end: content.length }]);
  expect(check('25%')).toEqual([]);
  expect(check(mark + ' 25% 是本次变化率。')).toHaveLength(1);
});
