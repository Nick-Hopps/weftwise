import { describe, expect, it } from 'vitest';
import { NoObjectGeneratedError } from 'ai';
import { collectStreamText, collectStreamObject } from '../stream-aggregate';

/** 由 parts 构造最小 AsyncIterable 流（模拟 AI SDK fullStream）。 */
function fullStreamOf(parts: unknown[]): AsyncIterable<unknown> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const p of parts) yield p;
    },
  };
}

/** 永不 settle 的 promise——模拟 SDK 在流错误路径下从不 resolve 的 DelayedPromise。 */
function never<T>(): Promise<T> {
  return new Promise<T>(() => {});
}

const USAGE = { inputTokens: 10, outputTokens: 20, totalTokens: 30 };
const TOTAL_USAGE = { inputTokens: 15, outputTokens: 25, totalTokens: 40 };
const META = { anthropic: { cacheReadInputTokens: 7 } };

describe('collectStreamText', () => {
  it('正常流：消费 fullStream 后聚合 text/usage/totalUsage/providerMetadata', async () => {
    const result = {
      fullStream: fullStreamOf([{ type: 'text-delta', text: 'po' }, { type: 'finish' }]),
      text: Promise.resolve('pong'),
      usage: Promise.resolve(USAGE),
      totalUsage: Promise.resolve(TOTAL_USAGE),
      providerMetadata: Promise.resolve(META),
    };
    const out = await collectStreamText(result as never);
    expect(out.text).toBe('pong');
    expect(out.usage).toEqual(USAGE);
    expect(out.totalUsage).toEqual(TOTAL_USAGE);
    expect(out.providerMetadata).toEqual(META);
  });

  it('流内 error part：rethrow 原始错误，且不 await 可能永不 settle 的 promise', async () => {
    const boom = Object.assign(new Error('bad response status code 524'), { statusCode: 524 });
    const result = {
      fullStream: fullStreamOf([{ type: 'error', error: boom }]),
      text: never<string>(),
      usage: never(),
      totalUsage: never(),
      providerMetadata: never(),
    };
    await expect(collectStreamText(result as never)).rejects.toBe(boom);
  });

  it('迭代 fullStream 本身抛错（如 abort）：原样上抛', async () => {
    const aborted = new Error('aborted');
    const result = {
      fullStream: {
        async *[Symbol.asyncIterator]() {
          yield { type: 'text-delta', text: 'x' };
          throw aborted;
        },
      },
      text: never<string>(),
      usage: never(),
      totalUsage: never(),
      providerMetadata: never(),
    };
    await expect(collectStreamText(result as never)).rejects.toBe(aborted);
  });

  it('abort part（timeout/取消，SDK 不抛错而是 emit abort part 后正常 close）：抛 AbortError，不返回部分成功', async () => {
    // 真实 SDK 语义：abort 时若已完成 ≥1 step，text/usage promise 会正常 resolve 半截结果——
    // 聚合层必须以 abort part 为准抛错，否则 timeout 被吞成截断的"成功"。
    const result = {
      fullStream: fullStreamOf([
        { type: 'text-delta', text: 'partial' },
        { type: 'abort' },
      ]),
      text: Promise.resolve('partial'),
      usage: Promise.resolve(USAGE),
      totalUsage: Promise.resolve(TOTAL_USAGE),
      providerMetadata: Promise.resolve(META),
    };
    const thrown = await collectStreamText(result as never).catch((e) => e);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).name).toBe('AbortError');
  });

  it('步内已产出部分内容后出错：仍以错误为准（不静默返回半截文本）', async () => {
    const boom = new Error('terminated');
    const result = {
      fullStream: fullStreamOf([
        { type: 'text-delta', text: 'partial' },
        { type: 'error', error: boom },
      ]),
      text: Promise.resolve('partial'),
      usage: Promise.resolve(USAGE),
      totalUsage: Promise.resolve(TOTAL_USAGE),
      providerMetadata: Promise.resolve(META),
    };
    await expect(collectStreamText(result as never)).rejects.toBe(boom);
  });
});

describe('collectStreamObject', () => {
  it('正常流：返回 object/usage/providerMetadata', async () => {
    const result = {
      fullStream: fullStreamOf([{ type: 'object', object: { ok: true } }, { type: 'finish' }]),
      object: Promise.resolve({ ok: true }),
      usage: Promise.resolve(USAGE),
      providerMetadata: Promise.resolve(META),
    };
    const out = await collectStreamObject(result as never);
    expect(out.object).toEqual({ ok: true });
    expect(out.usage).toEqual(USAGE);
    expect(out.providerMetadata).toEqual(META);
  });

  it('finish 解析失败：object promise reject 的 NoObjectGeneratedError 原样上抛（含 text，供恢复逻辑消费）', async () => {
    const err = new NoObjectGeneratedError({
      message: 'No object generated: could not parse the response.',
      text: '{"ok": true, "cap',
      response: { id: 'r', timestamp: new Date(), modelId: 'm' },
      usage: USAGE,
      finishReason: 'length',
    });
    const result = {
      fullStream: fullStreamOf([{ type: 'finish' }]),
      object: Promise.reject(err),
      usage: Promise.resolve(USAGE),
      providerMetadata: Promise.resolve(META),
    };
    const thrown = await collectStreamObject(result as never).catch((e) => e);
    expect(NoObjectGeneratedError.isInstance(thrown)).toBe(true);
    expect(thrown.text).toBe('{"ok": true, "cap');
    expect(thrown.usage).toEqual(USAGE);
  });

  it('流内 error part（网络类错误，object 永不 settle）：rethrow 原始错误，不挂死', async () => {
    const boom = Object.assign(new Error('bad response status code 524'), { statusCode: 524 });
    const result = {
      fullStream: fullStreamOf([{ type: 'error', error: boom }]),
      object: never(),
      usage: never(),
      providerMetadata: never(),
    };
    await expect(collectStreamObject(result as never)).rejects.toBe(boom);
  });
});
