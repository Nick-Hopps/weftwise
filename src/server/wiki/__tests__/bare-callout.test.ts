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
    expect(v).toEqual([{ line: 3, type: 'pitfall', head: '[!pitfall] ⚠ 常见误区', repairable: true }]);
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
    expect(out.skipped).toEqual([]);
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

  // 评审 C-2：逐行加 `> ` 这个手法在列表上下文里结构上就是错的。
  // `- [!pitfall] …` 会变成 `> - [!pitfall] …`：列表被劈成两段，blockquote 首子节点是
  // list 而非 paragraph，渲染侧 tagCalloutBlockquote 因此拿不到 data-callout——
  // 修了等于结构破坏 + 依然不渲染 + 判定器从此报「干净」，比不修更差。
  it('C-2：列表项内的裸 callout 判定为违规但**拒绝修复**', () => {
    const src = lines('- 步骤一', '- [!pitfall] 误区', '  别这么写。', '- 步骤三');
    const violations = findBareCalloutViolations(src);
    expect(violations).toHaveLength(1);
    expect(violations[0].repairable).toBe(false);

    const out = repairBareCallouts(src);
    expect(out.content).toBe(src);      // 逐字节不动
    expect(out.repaired).toEqual([]);
    expect(out.skipped).toHaveLength(1);
  });

  it('C-2：拒绝修复后判定仍报违规（否则三处复验会集体误报「已修好」）', () => {
    const src = lines('- 步骤一', '- [!quiz] 自测', '  题面？');
    expect(findBareCalloutViolations(repairBareCallouts(src).content)).toHaveLength(1);
  });

  it('C-2：顶层 callout 与列表内 callout 并存时，只修前者', () => {
    const src = lines('[!pitfall] 顶层', '可以修。', '', '- 列表', '- [!pitfall] 列表内', '  不能修。');
    const out = repairBareCallouts(src);
    expect(out.repaired).toHaveLength(1);
    expect(out.skipped).toHaveLength(1);
    expect(out.content).toContain('> [!pitfall] 顶层');
    expect(out.content).toContain('- [!pitfall] 列表内');
    expect(out.content).not.toContain('> - [!pitfall] 列表内');
  });

  // 评审 I-1：`---` 前无空行时 CommonMark 把它吃成 setext 标题。不认它，修复就只包住
  // marker 那一段、产出一个**空 callout**，题面降级成 <h2>、答案继续剧透，而两个判定器
  // 此后都报「干净」——四个判定点集体沉默。
  it('I-1：被吃成 setext 标题的分隔符连同答案一起吸收，不产出空 callout', () => {
    const src = lines('[!quiz] 自测', '', '题面？', '---', '答案：就是这样。');
    const out = repairBareCallouts(src);
    expect(out.content).toBe(lines('> [!quiz] 自测', '>', '> 题面？', '> ---', '> 答案：就是这样。'));
  });

  it('I-1：吸收之后，quiz 护栏能认出这是 setext 陷阱并给出可修复的违规', async () => {
    const { findQuizSeparatorViolations } = await import('../quiz-separator');
    const src = lines('[!quiz] 自测', '', '题面？', '---', '答案：就是这样。');
    const violations = findQuizSeparatorViolations(repairBareCallouts(src).content);
    expect(violations).toHaveLength(1);
    expect(violations[0].reason).toBe('setext-separator');
  });

  it('I-1：普通标题不会被误当成分隔符吸收', () => {
    const src = lines('[!pitfall] 误区', '正文。', '', '## 真标题', '', '后文。');
    const out = repairBareCallouts(src);
    expect(out.content).toContain('## 真标题');
    expect(out.content).not.toContain('> ## 真标题');
  });

  // 第二轮评审 C-A：marker 自成一段（后面隔了空行才是正文）时，原实现只包住 marker 那一行，
  // 产出一个**空 callout**、正文全留在外面，而两个判定器此后都报「干净」——与 C7 同一种失效，
  // 触发条件从「没有空行」变成「有空行」。
  it('C-A：marker 自成一段时吸收下一段当正文，不产出空 callout', () => {
    const src = lines('[!pitfall] ⚠ 常见误区', '', '正文。', '', '后文。');
    expect(repairBareCallouts(src).content).toBe(
      lines('> [!pitfall] ⚠ 常见误区', '>', '> 正文。', '', '后文。'),
    );
  });

  it('C-A：marker 自成一段的 quiz，题面/---/答案都被吸收', () => {
    const src = lines('[!quiz] 自测', '', '题面？', '', '---', '', '答案：x');
    const out = repairBareCallouts(src);
    expect(out.content).toBe(
      lines('> [!quiz] 自测', '>', '> 题面？', '>', '> ---', '>', '> 答案：x'),
    );
    expect(findBareCalloutViolations(out.content)).toEqual([]);
  });

  it('C-A：连正文都吸不到（marker 后直接是另一个 callout）→ 判不可修复，不修出空框', () => {
    const src = lines('[!pitfall] 只有标题', '', '## 小节');
    const violations = findBareCalloutViolations(src);
    expect(violations[0].repairable).toBe(false);
    expect(repairBareCallouts(src).content).toBe(src);
  });

  // 第二轮评审 C-B：脚注定义与列表项同一形状——逐行加 `> ` 会吞掉容器，
  // 正文里的 `[^1]` 引用悬空，产出的引用块首节点不是 `[!type]` 段落、依然拿不到 data-callout。
  it('C-B：脚注定义里的裸 callout 判不可修复', () => {
    const src = lines('正文[^1]。', '', '[^1]: [!note] 脚注里的 callout');
    const violations = findBareCalloutViolations(src);
    expect(violations).toHaveLength(1);
    expect(violations[0].repairable).toBe(false);
    expect(repairBareCallouts(src).content).toBe(src);
  });

  // 第二轮评审 I-A：`[!quiz] 自测` / `题面？` / `---` 连写时 marker 被吞进 setext 标题，
  // `child.type` 是 heading 不是 paragraph，原实现完全检测不到（整块渲染成 <h2>、答案照常剧透）。
  it('I-A：marker 被吞进 setext 标题时仍能判定并修复', () => {
    const src = lines('[!quiz] 自测', '题面？', '---', '答案：x');
    const violations = findBareCalloutViolations(src);
    expect(violations).toHaveLength(1);
    expect(violations[0].type).toBe('quiz');

    const out = repairBareCallouts(src);
    expect(out.content).toBe(lines('> [!quiz] 自测', '> 题面？', '> ---', '> 答案：x'));
  });

  it('I-A：修复后 quiz 护栏认出 setext 陷阱，链路继续往下走', async () => {
    const { findQuizSeparatorViolations } = await import('../quiz-separator');
    const src = lines('[!quiz] 自测', '题面？', '---', '答案：x');
    const v = findQuizSeparatorViolations(repairBareCallouts(src).content);
    expect(v).toHaveLength(1);
    expect(v[0].reason).toBe('setext-separator');
  });

  it('I-A：普通 setext 标题（首行不是 [!type]）不受影响', () => {
    const src = lines('真标题', '---', '正文。');
    expect(findBareCalloutViolations(src)).toEqual([]);
    expect(repairBareCallouts(src).content).toBe(src);
  });
});
