/**
 * enricher callout 形状护栏：违规 → 重写一次 → 仍违规则确定性修复 + warn。
 * 见 `docs/specs/2026-09-15-bare-callout-guard.md`。
 */
import { describe, expect, it, vi } from 'vitest';
import { reconcileBareCallouts } from '../bare-callout-guard';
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
      bareCalloutViolations: [{ line: 3, type: 'pitfall', head: '[!pitfall] ⚠ 常见误区' }],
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
