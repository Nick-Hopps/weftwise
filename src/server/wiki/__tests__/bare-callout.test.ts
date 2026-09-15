/**
 * 裸 callout 的判定与确定性修复。
 * 见 `docs/specs/2026-09-15-bare-callout-guard.md`。
 */
import { describe, expect, it } from 'vitest';
import { findBareCalloutViolations, repairBareCallouts } from '../bare-callout';

const lines = (...xs: string[]) => xs.join('\n');

describe('findBareCalloutViolations', () => {
  it('行首 [!type] 且不在引用块内 → 违规', () => {
    const v = findBareCalloutViolations(lines('正文。', '', '[!pitfall] ⚠ 常见误区', '别这么写。'));
    expect(v).toEqual([{ line: 3, type: 'pitfall', head: '[!pitfall] ⚠ 常见误区' }]);
  });

  it('合规的 > [!type] 不算违规', () => {
    expect(findBareCalloutViolations(lines('> [!pitfall] ⚠ 常见误区', '> 别这么写。'))).toEqual([]);
  });

  it('围栏代码块内的 [!type] 不算违规（那是在讲语法，不是 callout）', () => {
    const src = lines('```markdown', '[!pitfall] 示例', '```');
    expect(findBareCalloutViolations(src)).toEqual([]);
  });

  // 判据对齐渲染侧的 CALLOUT_RE（任意 `[\w-]+`），而不是另立一张「四种类型」白名单：
  // 精确语义是「这行若在引用块里，渲染侧就会把它变成 callout」。另立名单必然与渲染侧漂移。
  it('enricher 用错 type 名也算违规（渲染侧对 type 名不设限）', () => {
    expect(findBareCalloutViolations('[!warning] 模型自造的类型').map((v) => v.type)).toEqual([
      'warning',
    ]);
  });

  it('段落中间出现的 [!type] 不算违规（必须在段落首行行首）', () => {
    expect(findBareCalloutViolations('这句话里提到 [!quiz] 这个写法。')).toEqual([]);
  });

  it('逐条报告全部违规，按文档顺序', () => {
    const src = lines('[!background] 背景', '前置。', '', '[!quiz] 自测', '题面？');
    expect(findBareCalloutViolations(src).map((v) => [v.line, v.type])).toEqual([
      [1, 'background'],
      [4, 'quiz'],
    ]);
  });
});

describe('repairBareCallouts', () => {
  it('marker 段落整体包进引用块', () => {
    const out = repairBareCallouts(lines('正文。', '', '[!pitfall] ⚠ 常见误区', '别这么写。', '', '后文。'));
    expect(out.content).toBe(
      lines('正文。', '', '> [!pitfall] ⚠ 常见误区', '> 别这么写。', '', '后文。'),
    );
    expect(out.repaired).toHaveLength(1);
  });

  it('[!diagram] 吸收紧随的围栏代码块，空行变成 `>`（否则引用块在此终止）', () => {
    const src = lines('[!diagram] 📊 图示', '关系：', '', '```mermaid', 'flowchart LR', 'A --> B', '```', '', '后文。');
    expect(repairBareCallouts(src).content).toBe(
      lines('> [!diagram] 📊 图示', '> 关系：', '>', '> ```mermaid', '> flowchart LR', '> A --> B', '> ```', '', '后文。'),
    );
  });

  it('[!diagram] 吸收紧随的 $$ 块', () => {
    const src = lines('[!diagram] 📊 图示', '', '$$', 'E=mc^2', '$$', '', '后文。');
    expect(repairBareCallouts(src).content).toBe(
      lines('> [!diagram] 📊 图示', '>', '> $$', '> E=mc^2', '> $$', '', '后文。'),
    );
  });

  it('[!quiz] 吸收 --- 与其后恰好一个段落，产出 canonical 形态', () => {
    const src = lines('[!quiz] ❓ 自测', '题面？', '', '---', '', '答案。', '', '后文。');
    expect(repairBareCallouts(src).content).toBe(
      lines('> [!quiz] ❓ 自测', '> 题面？', '>', '> ---', '>', '> 答案。', '', '后文。'),
    );
  });

  it('[!quiz] 只吸收一个答案段落，后面的正文留在外面', () => {
    const src = lines('[!quiz] ❓ 自测', '题面？', '', '---', '', '答案。', '', '这是正文。');
    const out = repairBareCallouts(src);
    expect(out.content).toContain('> 答案。');
    expect(out.content).toContain('\n\n这是正文。');
    expect(out.content).not.toContain('> 这是正文。');
  });

  it('C3：[!diagram] 后的尾随段落**不**被吸收（图注还是正文无法结构化区分）', () => {
    const src = lines('[!diagram] 📊 图示', '', '```mermaid', 'A --> B', '```', '', '这句可能是图注也可能是正文。');
    const out = repairBareCallouts(src);
    expect(out.content).toContain('> ```');
    expect(out.content).not.toContain('> 这句可能是图注');
  });

  it('C4：已合规内容逐字节不变，且 repaired 为空', () => {
    const src = lines('> [!quiz] ❓ 自测', '> 题面？', '>', '> ---', '>', '> 答案。', '', '正文。');
    const out = repairBareCallouts(src);
    expect(out.content).toBe(src);
    expect(out.repaired).toEqual([]);
  });

  it('幂等：修复产物再跑一次零改动', () => {
    const src = lines('[!diagram] 📊 图示', '关系：', '', '```mermaid', 'A --> B', '```', '', '后文。');
    const once = repairBareCallouts(src).content;
    const twice = repairBareCallouts(once);
    expect(twice.content).toBe(once);
    expect(twice.repaired).toEqual([]);
  });

  it('修复后 quiz 分隔符护栏才看得见东西（C2 的顺序依据）', async () => {
    const { findQuizSeparatorViolations } = await import('../quiz-separator');
    // 裸形态：quiz 探测器只遍历 blockquote，什么都发现不了
    const bare = lines('[!quiz] ❓ 自测', '题面？', '', '答案：就是这样。');
    expect(findQuizSeparatorViolations(bare)).toEqual([]);
    // 形状修好之后，缺分隔符这件事才暴露出来
    expect(findQuizSeparatorViolations(repairBareCallouts(bare).content).length).toBeGreaterThan(0);
  });
});
