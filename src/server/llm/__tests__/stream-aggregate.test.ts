import { describe, expect, it } from 'vitest';
import { NoObjectGeneratedError } from 'ai';
import { collectStreamText, collectStreamObject } from '../stream-aggregate';
import { summarizeGenerationError } from '../generation-error';
import { decideJobFailureAction, MAX_RETRIES } from '../../jobs/worker';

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

// ---------------------------------------------------------------------------
// error part 载荷归一化（2026-09-10）
//
// SDK 对 `part.error` 不做类型保证，三个 provider 三种形态（见
// docs/specs/2026-09-10-stream-error-normalization.md 第一节）。非 Error 载荷
// 直抵下游会同时打瞎 summarizeGenerationError、lint-service 的 String(error)
// 和 worker 的重试判定——lint job 7a773087 三连失败即此。
// ---------------------------------------------------------------------------

/** 让裸载荷走完整条 error part 路径，返回实际抛出物。 */
async function throwOfErrorPart(payload: unknown): Promise<unknown> {
  const result = {
    fullStream: fullStreamOf([{ type: 'error', error: payload }]),
    object: never(),
    usage: never(),
    providerMetadata: never(),
  };
  return collectStreamObject(result as never).catch((e) => e);
}

describe('error part 非 Error 载荷归一化', () => {
  it('裸对象（openai 形态 {message,type,code}）：包成 Error，message 含主文案与序列化片段，cause 是原载荷', async () => {
    const payload = { message: 'upstream connection closed', type: 'server_error', code: 524 };
    const thrown = await throwOfErrorPart(payload);

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain('upstream connection closed');
    expect((thrown as Error).message).toContain('524');
    expect((thrown as Error).cause).toBe(payload);
  });

  it('裸字符串（openai-compatible 形态）：包成 Error，message 含该字符串，cause 是原字符串', async () => {
    const thrown = await throwOfErrorPart('rate limit exceeded');

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain('rate limit exceeded');
    expect((thrown as Error).cause).toBe('rate limit exceeded');
  });

  it('裸对象（anthropic 形态 {type,message}）：type 也进 message——anthropic 不给状态码，type 是唯一可判定信号', async () => {
    const thrown = await throwOfErrorPart({ type: 'overloaded_error', message: 'Overloaded' });

    expect((thrown as Error).message).toContain('Overloaded');
    expect((thrown as Error).message).toContain('overloaded_error');
  });

  it('状态码只在 statusCode（无 message 字段）：仍进 message，且 job 级判定为可重试', async () => {
    const thrown = await throwOfErrorPart({ statusCode: 503, detail: 'bad gateway' });

    expect((thrown as Error).message).toContain('503');
    expect(decideJobFailureAction(thrown, 1, MAX_RETRIES)).toBe('retry');
  });

  it('敏感字段：message 中值被遮蔽，cause 中保持原值', async () => {
    const payload = { message: 'unauthorized', authorization: 'Bearer sk-secret-123', apiKey: 'sk-abc' };
    const thrown = await throwOfErrorPart(payload);

    expect((thrown as Error).message).not.toContain('sk-secret-123');
    expect((thrown as Error).message).not.toContain('sk-abc');
    expect((thrown as Error).message).toContain('***');
    expect(((thrown as Error).cause as Record<string, string>).authorization).toBe('Bearer sk-secret-123');
  });

  it('超长载荷：序列化片段截断到 500 字符', async () => {
    const thrown = await throwOfErrorPart({ message: 'boom', blob: 'x'.repeat(5000) });

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain('boom');
    // 序列化片段确实拼上了（否则本例会因裸对象自带短 message 而假通过）
    expect((thrown as Error).message).toContain('xxx');
    expect((thrown as Error).message.length).toBeLessThan(700);
  });

  it('循环引用载荷：序列化不抛二次错误', async () => {
    const payload: Record<string, unknown> = { message: 'cyclic' };
    payload.self = payload;
    const thrown = await throwOfErrorPart(payload);

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toContain('cyclic');
  });

  it('Error 实例载荷：仍原样上抛，不包装（契约收窄后不变的那一半）', async () => {
    const boom = Object.assign(new Error('bad response status code 524'), { statusCode: 524 });
    const thrown = await throwOfErrorPart(boom);

    expect(thrown).toBe(boom);
  });

  it('主文案里内联的凭证也遮蔽——凭证回显最常见的落点是文案本身，不是键名', async () => {
    const thrown = await throwOfErrorPart({
      message: 'Auth failed: header Authorization: Bearer sk-live-12345 rejected',
    });

    expect((thrown as Error).message).not.toContain('sk-live-12345');
    expect((thrown as Error).message).toContain('***');
  });

  it('超长裸字符串（网关整页 HTML 错误页）：主文案也截断，不只截序列化片段', async () => {
    const thrown = await throwOfErrorPart(`<html>${'y'.repeat(4000)}</html>`);

    expect((thrown as Error).message.length).toBeLessThan(1200);
  });

  it('cookie 等回显请求头的键名同样遮蔽', async () => {
    const thrown = await throwOfErrorPart({ message: 'denied', cookie: 'session=abc123' });

    expect((thrown as Error).message).not.toContain('abc123');
  });

  it('各类 *_token 凭证键名都要遮——收紧 token 匹配不得放跑真凭证', async () => {
    const thrown = await throwOfErrorPart({
      message: 'denied',
      api_token: 'AAA-secret',
      session_token: 'BBB-secret',
      csrf_token: 'CCC-secret',
      jwt: 'DDD-secret',
      access_key: 'EEE-secret',
      pwd: 'FFF-secret',
    });

    for (const leak of ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF']) {
      expect((thrown as Error).message).not.toContain(`${leak}-secret`);
    }
  });

  it('复数 tokens 键但值是字符串仍视为凭证——用量计数一定是数字', async () => {
    const thrown = await throwOfErrorPart({ message: 'denied', tokens: 'GGG-secret' });

    expect((thrown as Error).message).not.toContain('GGG-secret');
  });

  it('Basic 认证头与大小写变体也遮蔽', async () => {
    const thrown = await throwOfErrorPart({
      message: 'Authorization: Basic dXNlcjpwYXNz rejected; bearer sk-live-99887766 too',
    });

    expect((thrown as Error).message).not.toContain('dXNlcjpwYXNz');
    expect((thrown as Error).message).not.toContain('sk-live-99887766');
  });

  it('用量字段不被误伤——total_tokens 是排障最需要的信息，不该当成凭证遮掉', async () => {
    const thrown = await throwOfErrorPart({
      message: 'budget exceeded',
      usage: { total_tokens: 99123, prompt_tokens: 4567 },
    });

    expect((thrown as Error).message).toContain('99123');
    expect((thrown as Error).message).toContain('4567');
  });

  it('非环的共享引用不被误标 [Circular]', async () => {
    const shared = { a: 1 };
    const thrown = await throwOfErrorPart({ message: 'shared', x: shared, y: shared });

    expect((thrown as Error).message).not.toContain('[Circular]');
  });

  it('归一化后的 Error 能被 summarizeGenerationError 提取出非空 detail', async () => {
    const thrown = await throwOfErrorPart({ message: 'upstream connection closed', code: 524 });
    const summary = summarizeGenerationError(thrown, { includeRawText: false });

    expect(thrown).toBeInstanceOf(Error);
    expect(summary.detail).toBeTruthy();
    expect(summary.detail).toContain('upstream connection closed');
    // detail 只到主文案：summarizeGenerationError 优先读 cause.message，而 cause 是原载荷。
    // 状态码仍随 error.message 进入 job_events.message（lint-service:174），故不为此
    // 改动四个消费方共用的取值顺序——见 spec 第六节 Minor-1。
    expect((thrown as Error).message).toContain('524');
  });
});
