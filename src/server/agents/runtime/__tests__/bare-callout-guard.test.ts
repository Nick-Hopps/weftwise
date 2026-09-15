/**
 * enricher callout 形状护栏：违规 → 重写一次 → 仍违规则确定性修复 + warn。
 * 见 `docs/specs/2026-09-15-bare-callout-guard.md`。
 */
import { describe, expect, it, vi } from 'vitest';
import { reconcileBareCallouts, finalizeCalloutShape } from '../bare-callout-guard';
import { findBareCalloutViolations } from '@/server/wiki/bare-callout';
import type { AgentRunResult } from '../agent-loop';

const result = (content: unknown): AgentRunResult =>
  ({ output: { action: 'update', path: 'wiki/s/p.md', content } }) as unknown as AgentRunResult;

const BARE = ['正文。', '', '[!pitfall] ⚠ 常见误区', '别这么写。'].join('\n');
const OK = ['正文。', '', '> [!pitfall] ⚠ 常见误区', '> 别这么写。'].join('\n');

describe('reconcileBareCallouts', () => {
  it('合规产物原样返回（连同对象本体），不重写', async () => {
    const first = result(OK);
    const rerun = vi.fn();
    const out = await reconcileBareCallouts({ first, rerun, emit: vi.fn(), slug: 'p' });
    expect(out).toBe(first);
    expect(rerun).not.toHaveBeenCalled();
  });

  it('违规 → 重写一次；第二次合规就用它，不做确定性修复', async () => {
    const rerun = vi.fn(async () => result(OK));
    const emit = vi.fn();
    const out = await reconcileBareCallouts({ first: result(BARE), rerun, emit, slug: 'p' });
    expect(rerun).toHaveBeenCalledTimes(1);
    expect((out.output as { content: string }).content).toBe(OK);
    expect(emit).not.toHaveBeenCalled();
  });

  it('重写时把 violations 拼回输入，模型才知道错在哪', async () => {
    const rerun = vi.fn(async () => result(OK));
    await reconcileBareCallouts({ first: result(BARE), rerun, emit: vi.fn(), slug: 'p' });
    expect(rerun).toHaveBeenCalledWith({
      bareCalloutViolations: [{ line: 3, type: 'pitfall', head: '[!pitfall] ⚠ 常见误区', repairable: true }],
    });
  });

  it('第二次仍违规 → 确定性修复 + emit warn', async () => {
    const rerun = vi.fn(async () => result(BARE));
    const emit = vi.fn();
    const out = await reconcileBareCallouts({ first: result(BARE), rerun, emit, slug: 'p' });
    expect((out.output as { content: string }).content).toBe(OK);
    expect(emit).toHaveBeenCalledWith(
      'ingest:warn',
      expect.stringContaining('wrapped deterministically'),
      expect.objectContaining({ slug: 'p' }),
    );
  });

  it('产物没有 content（结构异常）→ 原样返回，交既有 schema 校验处理', async () => {
    const first = result(undefined);
    const rerun = vi.fn();
    expect(await reconcileBareCallouts({ first, rerun, emit: vi.fn(), slug: 'p' })).toBe(first);
    expect(rerun).not.toHaveBeenCalled();
  });
});

/**
 * 评审 C-1：两道护栏的 `rerun` 都是**从原始 input 重跑模型**，不携带上一道的确定性修复。
 * 于是存在这条真实路径——形状护栏确定性包好了引用块，分隔符护栏发现「有答案没分隔符」
 * 又去重跑，模型再次整页脱模返回裸页，而 `findQuizSeparatorViolations(裸页)` **等于 0**
 * （它只遍历 blockquote，对裸页是瞎的），于是裸页被当合规产物落库，第一道的修复整个丢失。
 */
describe('finalizeCalloutShape —— 护栏组的确定性收口', () => {
  const BARE_QUIZ = ['[!quiz] 自测', '题面？', '', '答案：就是这样。'].join('\n');

  it('复现 C-1：第二道护栏返回裸页时，收口把形状补回来', async () => {
    const { reconcileQuizSeparator } = await import('../quiz-separator-guard');

    // 第一道：模型两次都脱模 → 确定性包好
    let r = await reconcileBareCallouts({
      first: result(BARE_QUIZ),
      rerun: async () => result(BARE_QUIZ),
      emit: vi.fn(),
      slug: 'p',
    });
    expect(findBareCalloutViolations((r.output as { content: string }).content)).toEqual([]);

    // 第二道：发现缺分隔符 → 重跑 → 模型又吐裸页 → 它对裸页判 0 违规，原样放行
    r = await reconcileQuizSeparator({
      first: r,
      rerun: async () => result(BARE_QUIZ),
      emit: vi.fn(),
      slug: 'p',
    });
    expect(findBareCalloutViolations((r.output as { content: string }).content)).toHaveLength(1);

    // 收口：形状被补回，且答案已被分隔符折进去
    const emit = vi.fn();
    const out = finalizeCalloutShape(r, emit, 'p');
    const content = (out.output as { content: string }).content;
    expect(findBareCalloutViolations(content)).toEqual([]);
    expect(content).toContain('> ---');
    expect(emit).toHaveBeenCalledWith(
      'ingest:warn',
      expect.stringContaining('still broken after guards'),
      expect.objectContaining({ slug: 'p' }),
    );
  });

  it('合规内容逐字节不变、不 emit（C4）', () => {
    const ok = ['> [!quiz] 自测', '> 题面？', '>', '> ---', '>', '> 答案。'].join('\n');
    const first = result(ok);
    const emit = vi.fn();
    expect(finalizeCalloutShape(first, emit, 'p')).toBe(first);
    expect(emit).not.toHaveBeenCalled();
  });

  it('列表内的裸 callout 不修但必须报出来，否则就是静默放行', () => {
    const src = ['- 步骤', '- [!pitfall] 误区', '  别这么写。'].join('\n');
    const emit = vi.fn();
    const out = finalizeCalloutShape(result(src), emit, 'p');
    expect((out.output as { content: string }).content).toBe(src);
    expect(emit).toHaveBeenCalledWith(
      'ingest:warn',
      expect.stringContaining('inside list items'),
      expect.objectContaining({ slug: 'p' }),
    );
  });

  it('幂等：对收口产物再收口一次零改动', () => {
    const once = finalizeCalloutShape(result(BARE_QUIZ), vi.fn(), 'p');
    const twice = finalizeCalloutShape(once, vi.fn(), 'p');
    expect(twice).toBe(once);
  });

  // 第二轮评审 I-B：整页 callout 都在列表项/脚注里时一个字节都包不了，
  // 原实现仍 emit `wrapped deterministically` 且 payload 里 `repaired: []` —— 假证据。
  it('I-B：一个都包不了时换措辞并带上 skipped，不谎称已包裹', async () => {
    const inList = ['- 步骤', '- [!pitfall] 误区', '  别这么写。'].join('\n');
    const emit = vi.fn();
    const out = await reconcileBareCallouts({
      first: result(inList),
      rerun: async () => result(inList),
      emit,
      slug: 'p',
    });
    expect((out.output as { content: string }).content).toBe(inList);
    const [, message, data] = emit.mock.calls[0] as [string, string, { skipped: unknown[] }];
    expect(message).toContain('cannot be auto-wrapped');
    expect(message).not.toContain('wrapped deterministically');
    expect(data.skipped).toHaveLength(1);
  });

  it('I-B：确实包了东西时仍报 wrapped，并一并带上 skipped', async () => {
    const mixed = ['[!pitfall] 顶层', '可以修。', '', '- 列表', '- [!quiz] 列表内', '  题面？'].join('\n');
    const emit = vi.fn();
    await reconcileBareCallouts({
      first: result(mixed),
      rerun: async () => result(mixed),
      emit,
      slug: 'p',
    });
    const [, message, data] = emit.mock.calls[0] as [string, string, { repaired: unknown[]; skipped: unknown[] }];
    expect(message).toContain('wrapped deterministically');
    expect(data.repaired).toHaveLength(1);
    expect(data.skipped).toHaveLength(1);
  });
});
