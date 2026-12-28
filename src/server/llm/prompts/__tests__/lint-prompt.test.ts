import { describe, it, expect } from 'vitest';
import {
  LINT_SYSTEM_PROMPT,
  LintResultSchema,
  buildLintUserPrompt,
} from '../lint-prompt';
import type { PromptContext } from '../prompt-context';

const ctxJapanese: PromptContext = {
  language: 'Japanese',
  subject: { slug: 'general', name: 'General', description: '' },
};

const ctxEnglish: PromptContext = { language: 'English' };

const samplePages = [
  { slug: 'foo', title: 'Foo', content: 'body of foo' },
];

describe('buildLintUserPrompt – language directive', () => {
  it('prepends OUTPUT LANGUAGE with the configured language', () => {
    const out = buildLintUserPrompt(samplePages, ctxJapanese);
    expect(out).toMatch(/^=== OUTPUT LANGUAGE ===/);
    expect(out).toMatch(/MUST be written in \*\*Japanese\*\*/);
  });

  it('renders the subject section when ctx.subject is set', () => {
    const out = buildLintUserPrompt(samplePages, ctxJapanese);
    expect(out).toContain('General');
    expect(out).toContain('Active subject');
  });

  it('omits the subject section when ctx.subject is undefined', () => {
    const out = buildLintUserPrompt(samplePages, ctxEnglish);
    expect(out).not.toContain('Active subject');
  });

  it('still emits the directive when pages array is empty', () => {
    const out = buildLintUserPrompt([], ctxJapanese);
    expect(out).toMatch(/^=== OUTPUT LANGUAGE ===/);
    expect(out).toContain('Japanese');
    expect(out).toContain('No wiki pages provided');
  });

  it('要求可由服务端核验的目标与逐页原文证据', () => {
    expect(LINT_SYSTEM_PROMPT).toContain('targetSlug');
    expect(LINT_SYSTEM_PROMPT).toContain('exact, verbatim quote');
    expect(LINT_SYSTEM_PROMPT).not.toContain('better to flag a false positive');

    expect(LintResultSchema.safeParse({
      findings: [{
        type: 'missing-crossref',
        severity: 'warning',
        pageSlug: 'source',
        targetSlug: 'target',
        evidence: [{ pageSlug: 'source', quote: 'Target is discussed here.' }],
        description: 'The source mentions Target without a link.',
        suggestedFix: 'Link Target.',
      }],
    }).success).toBe(true);
  });
});

describe('长文语义检查', () => {
  const padding = '这里是初稿的阅读顺序，只说明记录过程。\n\n'.repeat(680);
  const excerpt = (content: string) => buildLintUserPrompt([{ slug: 'a', title: '实验记录', content }], ctxEnglish);
  it('完整给出短文，长文送入后半部分的行列、条件和定义', () => {
    const header = '## 试验甲的开发集\n\n注：本轮使用热缓存。\n\n| 节点 | 延迟（毫秒） |\n|---|---:|';
    const table = header + '\n| 乙 | −25.5 |\n| 丙 | 12.3 |';
    const definition = '当日达成率定义为提交人数除以实际到场人数。';
    expect(excerpt(table)).toContain(table);
    const subject = ['导言和范围。', padding, table, padding, definition, padding, '本节小结。'].join('\n\n');
    const prompt = excerpt(subject);
    for (const expected of ['导言和范围。', table, definition, '本节小结。']) expect(prompt).toContain(expected);
    expect(prompt.length - excerpt('').length).toBeLessThanOrEqual(10_000);
    expect(prompt).toContain('[…]');
  });

  it('超长表格保留表头、整行和尾行之间的缺省标记，保留 CRLF', () => {
    const head = '| 任务 | 毫秒 |\r\n|---|---:|';
    const rows = Array.from({ length: 1200 }, (_, i) => '| 任务 ' + i + ' 🧪 | ' + i + '.5 |');
    const prompt = excerpt([head, ...rows].join('\r\n'));
    expect(prompt).toContain(head);
    expect(prompt).toContain(rows.at(-1));
    const included = prompt.split(/\r?\n/).filter(line => line.includes('🧪'));
    expect(included.length).toBeGreaterThan(2);
    expect(included.every(line => rows.includes(line))).toBe(true);
    expect(prompt.length - excerpt('').length).toBeLessThanOrEqual(10_000);
  });

  it('超长段落不截断数字或代理对，不截出代码里的假表格', () => {
    const literal = '~~~\n' + '| 伪数据 | 2 |\n'.repeat(1200) + '~~~';
    const prompt = excerpt('甲'.repeat(9999) + '🧪199.9%。\n\n' + literal + '\n\n实际温度为 −25 °C。');
    expect(prompt).not.toMatch(/[\uD800-\uDFFF]/u);
    expect(prompt).not.toContain('伪数据');
    expect(prompt).toContain('实际温度为 −25 °C。');
  });

  it('所选表格同时保留紧随其后的单位勘误，避免用独立数字行作结论', () => {
    const note = '注：上表的 C 组为秒，其余组以毫秒记录。';
    const more = Array.from({ length: 160 }, (_, i) => '## 检查点 ' + i + '\n\n实验的整体速度为 ' + i + '.2%。').join('\n\n');
    const table = '| 分组 | 记录数值 |\n|:---|---:|\n| C | 24.0 |';
    const prompt = excerpt([more, table, note, more, more].join('\n\n'));
    expect(prompt).toContain(table + '\n\n' + note);
  });
});
