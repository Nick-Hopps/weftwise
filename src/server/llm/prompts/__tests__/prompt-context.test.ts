import { describe, it, expect } from 'vitest';
import { renderLanguageDirective, renderExpositionDirective, renderAugmentationDirective, renderBriefExpansionDirective } from '../prompt-context';

describe('renderLanguageDirective', () => {
  it('puts the language name in the MUST instruction line', () => {
    const out = renderLanguageDirective('Chinese');
    expect(out).toMatch(/MUST be written in \*\*Chinese\*\*/);
  });

  it('explicitly forbids translating slugs / wikilinks / frontmatter keys / code', () => {
    const out = renderLanguageDirective('Japanese');
    expect(out).toMatch(/slug/i);
    expect(out).toMatch(/wikilink|\[\[/i);
    expect(out).toMatch(/frontmatter/i);
    expect(out).toMatch(/code/i);
  });

  it('starts with a clear OUTPUT LANGUAGE marker', () => {
    const out = renderLanguageDirective('English');
    expect(out).toMatch(/^=== OUTPUT LANGUAGE ===/);
  });

  it('renders deterministically for the same input', () => {
    expect(renderLanguageDirective('English')).toBe(renderLanguageDirective('English'));
  });
});

describe('renderExpositionDirective', () => {
  it('off 档退回纯忠实渲染（禁止来源外知识与 callout）', () => {
    const out = renderExpositionDirective('off');
    expect(out).toMatch(/FAITHFUL MODE/);
    expect(out).toMatch(/Do NOT add/i);
    expect(out).toMatch(/[Nn]o callouts/);
  });

  it('忠实档中难点和大纲不能授权补算或将个例推广到一般情形', () => {
    const faithful = renderExpositionDirective('off');
    expect(faithful).toMatch(/overrides teaching requests.*difficulty notes.*outline/i);
    expect(faithful).toMatch(/Do not compute additional results, generalize from one case or ask a later stage/i);
    expect(faithful).toMatch(/leave runningExample empty unless the source/i);
    for (const directive of [
      renderExpositionDirective('light'),
      renderExpositionDirective('standard'),
      renderExpositionDirective('deep'),
      renderBriefExpansionDirective(),
    ]) {
      expect(directive).not.toMatch(/Do not compute additional results|leave runningExample empty/i);
    }
  });

  it('standard 档要求自洽教学文章并允许引入自有知识', () => {
    const out = renderExpositionDirective('standard');
    expect(out).toMatch(/teaching article/i);
    expect(out).toMatch(/your own knowledge/i);
  });

  it('deep 比 light 讲解更充分（含 multiple/several 例子指令）', () => {
    expect(renderExpositionDirective('deep')).toMatch(/several worked examples|multiple/i);
    expect(renderExpositionDirective('light')).toMatch(/concise/i);
  });

  it('深度规则只在对应档位显式生效，忠实档和简报不冒充深度写作', () => {
    expect(renderExpositionDirective('deep')).toContain('DEEP MODE');
    expect(renderAugmentationDirective('deep')).toContain('DEEP MODE');
    for (const level of ['light', 'standard'] as const) {
      expect(renderExpositionDirective(level)).not.toContain('DEEP MODE');
      expect(renderAugmentationDirective(level)).not.toContain('DEEP MODE');
    }
    expect(renderExpositionDirective('off')).not.toContain('DEEP MODE');
    expect(renderBriefExpansionDirective()).not.toContain('DEEP MODE');
  });

  it('展开内容不假设下一步会核实所有内容', () => {
    for (const text of [renderExpositionDirective('standard'), renderBriefExpansionDirective(), renderAugmentationDirective('light')]) {
      expect(text).toMatch(/selective/i);
      expect(text).not.toMatch(/fact-checks the prose|scrutinises every callout/i);
    }
  });

  it('以 EXPOSITION DEPTH 标记开头', () => {
    expect(renderExpositionDirective('light')).toMatch(/^=== EXPOSITION DEPTH ===/);
  });

  it('同输入确定性输出', () => {
    expect(renderExpositionDirective('deep')).toBe(renderExpositionDirective('deep'));
  });
});

it('深度讲解复用已有推导，密度包含已有练习，简报只决定范围', () => {
  expect(renderExpositionDirective('deep')).toMatch(/already.*explained/i);
  expect(renderAugmentationDirective('deep')).toMatch(/existing.*(coverage|count)/i);
  expect(renderBriefExpansionDirective()).toMatch(/evidence/i);
  expect(renderExpositionDirective('off')).not.toMatch(/transfer|quiz/i);
});
