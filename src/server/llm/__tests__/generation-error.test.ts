import { describe, expect, it } from 'vitest';
import { NoObjectGeneratedError } from 'ai';
import { annotateLlmError, summarizeGenerationError } from '../generation-error';

/** 最小 route 桩：annotateLlmError 只读 task 与 logLabel。 */
const ROUTE = { task: 'lint', logLabel: 'anthropic/claude-sonnet-5' } as never;

describe('annotateLlmError', () => {
  it('把任务与模型写进 message——多供应商下「哪个任务打的哪个模型」是排障第一问', () => {
    const err = annotateLlmError(new Error('upstream connection closed'), ROUTE);

    expect(err.message).toContain('lint');
    expect(err.message).toContain('anthropic/claude-sonnet-5');
    expect(err.message).toContain('upstream connection closed');
  });

  it('返回同一对象且不破坏按身份判定的分支（schemaRetries 依赖 isInstance）', () => {
    const original = new NoObjectGeneratedError({
      message: 'No object generated: could not parse the response.',
      text: '{"ok": tru',
      response: { id: 'r', timestamp: new Date(), modelId: 'm' },
      usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
      finishReason: 'stop',
    });
    const annotated = annotateLlmError(original, ROUTE);

    expect(annotated).toBe(original);
    expect(NoObjectGeneratedError.isInstance(annotated)).toBe(true);
    expect((annotated as NoObjectGeneratedError).text).toBe('{"ok": tru');
  });

  it('幂等：错误会穿过多层 catch，重复标注不叠加前缀', () => {
    const err = new Error('boom');
    annotateLlmError(err, ROUTE);
    annotateLlmError(err, ROUTE);

    expect(err.message.match(/lint/g)).toHaveLength(1);
  });

  it('冻结的错误对象：静默降级，不用 TypeError 顶替掉真实错误', () => {
    const frozen = Object.freeze(new Error('frozen boom'));

    expect(() => annotateLlmError(frozen, ROUTE)).not.toThrow();
    expect(annotateLlmError(frozen, ROUTE)).toBe(frozen);
    expect(frozen.message).toContain('frozen boom');
  });

  it('非 Error 输入原样返回，不在错误路径上再抛错', () => {
    const payload = { message: 'raw' };

    expect(annotateLlmError(payload as never, ROUTE)).toBe(payload);
  });

  it('标注后 summarizeGenerationError 仍能提取 detail', () => {
    const err = annotateLlmError(new Error('upstream connection closed'), ROUTE);
    const summary = summarizeGenerationError(err, { includeRawText: false });

    expect(summary.detail).toContain('upstream connection closed');
  });
});
