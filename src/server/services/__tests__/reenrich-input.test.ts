import { describe, it, expect } from 'vitest';
import { buildReenrichInitialInput, reenrichSteps, buildProfileHint } from '../reenrich-service';

describe('reenrich input', () => {
  it('reenrichSteps 固定为 supplement → enricher fanout → verify', () => {
    const steps = reenrichSteps();
    expect(steps.map((s) => ('skillId' in s ? s.skillId : s.kind))).toEqual(['reenrich-supplement', 'ingest-enricher', 'verify']);
    expect((steps[0] as { injectPriorPageAs?: string }).injectPriorPageAs).toBe('draftContent');
  });

  it('initialInput 把现有正文 seed 进 writerOutputs 供 enricher 读 draft', () => {
    const input = buildReenrichInitialInput({
      slug: 'eigenvalues',
      title: 'Eigenvalues',
      summary: 's',
      subjectSlug: 'general',
      draftContent: '# Eigenvalues\nbody',
      languageDirective: 'LANG',
      augmentationDirective: 'AUG',
      profileHint: 'HINT',
    }) as {
      plan: { pages: Array<{ slug: string }> };
      writerOutputs: Array<{ path: string; content: string }>;
      existingPages: Array<{ slug: string }>;
      augmentationDirective: string;
    };
    expect(input.plan.pages[0].slug).toBe('eigenvalues');
    expect(input.writerOutputs[0].path).toBe('wiki/general/eigenvalues.md');
    expect(input.writerOutputs[0].content).toBe('# Eigenvalues\nbody');
    expect(input.existingPages[0].slug).toBe('eigenvalues'); // 命中 → action=update
    expect(input.augmentationDirective).toBe('AUG');
  });
});

describe('buildProfileHint（难点表驱动，P3）', () => {
  it('有背景 + 难点条目 → 提示含背景、难点概念与档位，且声明补充须中性', () => {
    const hint = buildProfileHint('有本科数学基础，不熟计算机', [
      { concept: 'TBN 基', difficulty: 'high', explainForms: ['worked-example'], note: null },
      { concept: '切线空间', difficulty: 'medium', explainForms: ['analogy'], note: '常与法线贴图混淆' },
    ]);
    expect(hint).toContain('有本科数学基础');
    expect(hint).toContain('TBN 基');
    expect(hint).toContain('high');
    expect(hint).toContain('常与法线贴图混淆');
    expect(hint.toLowerCase()).toContain('neutral'); // 强调补充写成中性、普遍适用
  });
  it('无背景、无难点 → 回落中性中级读者假设', () => {
    const hint = buildProfileHint('', []);
    expect(hint.toLowerCase()).toContain('general');
    expect(hint.toLowerCase()).toContain('intermediate');
  });
  it('无背景但有难点 → 难点条目仍注入', () => {
    const hint = buildProfileHint('', [
      { concept: '特征值', difficulty: 'low', explainForms: [], note: null },
    ]);
    expect(hint).toContain('特征值');
  });
});

describe('reenrichSteps 三阶段', () => {
  it('首步是 supplement，其后 enricher、verify', () => {
    const steps = reenrichSteps();
    expect(steps.map((s) => s.kind)).toEqual(['supplement', 'fanout', 'verify']);
    expect(steps[0]).toMatchObject({ kind: 'supplement', skillId: 'reenrich-supplement', injectPriorPageAs: 'draftContent', checkpointAs: 'supplement-page' });
  });
});

describe('reenrichSteps 的 enricher 步骤', () => {
  it('与 ingest 一样打开填图：公共能力在两条流水线里都生效', () => {
    const enricher = reenrichSteps().find((s) => 'skillId' in s && s.skillId === 'ingest-enricher');
    expect(enricher).toMatchObject({ resolveFigureSlots: true, injectPriorPageAs: 'draftContent', calloutGuards: true });
  });
});

describe('reenrichSteps 的图片行守卫', () => {
  it('enricher 与核查步骤都打开', () => {
    const steps = reenrichSteps();
    expect(steps.find((s) => 'skillId' in s && s.skillId === 'ingest-enricher')).toMatchObject({ protectAssetImages: true });
    expect(steps.find((s) => s.kind === 'verify')).toMatchObject({ protectAssetImages: true, injectPriorPageAs: 'content' });
  });
});

describe('buildReenrichInitialInput 携带 profileHint', () => {
  it('把 profileHint 写进 initialInput（供 orchestrator 转发给 supplement）', () => {
    const input = buildReenrichInitialInput({
      slug: 'qs', title: 'QS', summary: 's', subjectSlug: 'general',
      draftContent: '# body', languageDirective: 'L', augmentationDirective: 'A',
      profileHint: 'reader is a beginner',
    }) as { profileHint?: string; writerOutputs?: unknown[] };
    expect(input.profileHint).toBe('reader is a beginner');
    // writerOutputs 仍 seed 现有正文供 supplement 的 draftContent 注入
    expect(input.writerOutputs).toEqual([{ action: 'update', path: 'wiki/general/qs.md', content: '# body' }]);
  });
});
