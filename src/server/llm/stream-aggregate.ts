/**
 * 流式调用的聚合层：把 streamText / streamObject 消费成与 generateText / generateObject
 * 等价的一次性结果，供「非流式改流式」的调用点共用。
 *
 * 为什么必须消费 fullStream 而不是直接 await 各 promise 字段（SDK ai@5 实测语义）：
 * - 流中途出错（网络断开、网关 5xx）时，错误只作为 `{type:'error'}` part 进入 fullStream；
 *   `text` / `object` 等 DelayedPromise 可能**永不 settle**（streamObject 的 _object 只在
 *   finish chunk 到达后才 resolve/reject），直接 await 会挂死。
 * - streamText 在零 step 失败时以 NoOutputGeneratedError reject 各 promise，但真实错误
 *   （如 524）只在 error part 里——rethrow error part 才能让 worker 的 isRetryableError
 *   与 summarizeGenerationError 拿到与非流式一致的错误对象。
 * - streamObject 的 finish 解析/校验失败不产生 error part，而是 reject `object` promise
 *   （NoObjectGeneratedError 携带 text/usage）——这条路径必须原样上抛，
 *   recoverStructuredOutput / schemaRetries 依赖 err.text。
 */
import type { streamObject, streamText, ToolSet } from 'ai';

type StreamTextResultLike<TOOLS extends ToolSet> = Pick<
  ReturnType<typeof streamText<TOOLS>>,
  'fullStream' | 'text' | 'usage' | 'totalUsage' | 'providerMetadata'
>;

type StreamObjectResultLike<T> = Pick<
  ReturnType<typeof streamObject<{ output: 'object'; schema: import('zod').ZodType<T> }>>,
  'fullStream' | 'object' | 'usage' | 'providerMetadata'
>;

/**
 * 消费 fullStream 并返回第一个 error part（无错误返回 undefined）。
 * 迭代自身抛出的错误（abort、致命传输错误）原样上抛。
 * 出错后继续消费剩余 part——工具循环里错误可能出现在中间 step，
 * 提前 break 会让 SDK 内部 stitchable stream 悬挂。
 */
async function drainFullStream(
  stream: AsyncIterable<{ type: string; error?: unknown }>,
): Promise<unknown | undefined> {
  let firstError: unknown;
  for await (const part of stream) {
    if (part.type === 'error' && firstError === undefined) {
      firstError = part.error ?? new Error('stream error part without error payload');
    }
  }
  return firstError;
}

/** streamText → generateText 等价聚合结果。 */
export async function collectStreamText<TOOLS extends ToolSet>(
  result: StreamTextResultLike<TOOLS>,
): Promise<{
  text: string;
  usage: Awaited<StreamTextResultLike<TOOLS>['usage']>;
  totalUsage: Awaited<StreamTextResultLike<TOOLS>['totalUsage']>;
  providerMetadata: Awaited<StreamTextResultLike<TOOLS>['providerMetadata']>;
}> {
  const error = await drainFullStream(result.fullStream);
  if (error !== undefined) throw error;
  const [text, usage, totalUsage, providerMetadata] = await Promise.all([
    result.text,
    result.usage,
    result.totalUsage,
    result.providerMetadata,
  ]);
  return { text, usage, totalUsage, providerMetadata };
}

/** streamObject → generateObject 等价聚合结果。 */
export async function collectStreamObject<T>(
  result: StreamObjectResultLike<T>,
): Promise<{
  object: Awaited<StreamObjectResultLike<T>['object']>;
  usage: Awaited<StreamObjectResultLike<T>['usage']>;
  providerMetadata: Awaited<StreamObjectResultLike<T>['providerMetadata']>;
}> {
  const error = await drainFullStream(result.fullStream);
  if (error !== undefined) throw error;
  // finish 已到达：object 要么 resolve，要么以 NoObjectGeneratedError reject（原样上抛）。
  const object = await result.object;
  const [usage, providerMetadata] = await Promise.all([result.usage, result.providerMetadata]);
  return { object, usage, providerMetadata };
}
