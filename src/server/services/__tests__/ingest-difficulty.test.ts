import { describe, expect, it } from 'vitest';
import { extractDifficultyPriors } from '../ingest-difficulty';

describe('extractDifficultyPriors', () => {
  it('把 plan 条目的 difficulties 展平成先验行，pageSlug 绑定条目 slug', () => {
    const rows = extractDifficultyPriors([
      {
        slug: 'eigen-page',
        difficulties: [
          { concept: '特征值', difficulty: 'high', explainForms: ['derivation', 'diagram'], note: '抽象跳步多' },
          { concept: 'Rank', difficulty: 'medium', explainForms: ['worked-example'] },
        ],
      },
      { slug: 'intro-page', difficulties: [] },
      { slug: 'no-field-page' },
    ]);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      conceptKey: '特征值',
      label: '特征值',
      pageSlug: 'eigen-page',
      prior: 'high',
      explainForms: ['derivation', 'diagram'],
      note: '抽象跳步多',
    });
    expect(rows[1].pageSlug).toBe('eigen-page');
    expect(rows[1].note).toBeNull();
  });

  it('宽容过滤非法条目（LLM 输出经 JSON schema 但枚举未必被 provider 强制）', () => {
    const rows = extractDifficultyPriors([
      {
        slug: 'p',
        difficulties: [
          { concept: '', difficulty: 'high', explainForms: [] },
          { concept: 'ok', difficulty: 'extreme', explainForms: [] },
          { concept: 'ok2', difficulty: 'low', explainForms: ['vibes', 'analogy'] },
        ],
      },
    ]);
    // 空 concept 与非法 difficulty 整条丢弃；非法 explainForm 逐个过滤但条目保留
    expect(rows).toHaveLength(1);
    expect(rows[0].conceptKey).toBe('ok2');
    expect(rows[0].explainForms).toEqual(['analogy']);
  });

  it('同 concept 跨页出现时保留首个（先验以首个声明页为绑定页）', () => {
    const rows = extractDifficultyPriors([
      { slug: 'a', difficulties: [{ concept: 'tensor', difficulty: 'high', explainForms: [] }] },
      { slug: 'b', difficulties: [{ concept: 'tensor', difficulty: 'low', explainForms: [] }] },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].pageSlug).toBe('a');
    expect(rows[0].prior).toBe('high');
  });

  it('去重键与 repo 归一化同口径：大小写/空白变体视为同一 concept（评审 Minor-3）', () => {
    const rows = extractDifficultyPriors([
      { slug: 'a', difficulties: [{ concept: 'Jump Flood', difficulty: 'high', explainForms: [] }] },
      { slug: 'b', difficulties: [{ concept: 'jump-flood', difficulty: 'low', explainForms: [] }] },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].pageSlug).toBe('a');
    expect(rows[0].prior).toBe('high');
  });
});
