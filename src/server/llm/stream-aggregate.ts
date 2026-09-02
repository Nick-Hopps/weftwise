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
import type { LanguageModelUsage, ProviderMetadata } from 'ai';

// 结构化最小类型（而非 Pick<ReturnType<typeof streamText>>）：
// 只声明聚合层真正消费的字段，避免与 SDK 泛型签名耦合。
interface StreamTextResultLike {
  fullStream: AsyncIterable<{ type: string; error?: unknown }>;
  text: Promise<string>;
  usage: Promise<LanguageModelUsage>;
  totalUsage: Promise<LanguageModelUsage>;
  providerMetadata: Promise<ProviderMetadata | undefined>;
}

interface StreamObjectResultLike<T> {
  fullStream: AsyncIterable<{ type: string; error?: unknown }>;
  object: Promise<T>;
  usage: Promise<LanguageModelUsage>;
  providerMetadata: Promise<ProviderMetadata | undefined>;
}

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
    // streamText 的 abort（timeout/取消）不抛错也不产生 error part——SDK 在 pull 处把
    // AbortError 转成 `{type:'abort'}` part 后正常 close，已完成 step 的 text/usage
    // promise 甚至会正常 resolve 半截结果。必须显式抛错，否则 timeout 被吞成截断的"成功"。
    if (part.type === 'abort' && firstError === undefined) {
      const err = new Error('The stream was aborted (timeout or caller abort)');
      err.name = 'AbortError';
      firstError = err;
    }
  }
  return firstError;
}

/** streamText → generateText 等价聚合结果。 */
export async function collectStreamText(
  result: StreamTextResultLike,
): Promise<{
  text: string;
  usage: LanguageModelUsage;
  totalUsage: LanguageModelUsage;
  providerMetadata: ProviderMetadata | undefined;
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
  object: T;
  usage: LanguageModelUsage;
  providerMetadata: ProviderMetadata | undefined;
}> {
  const error = await drainFullStream(result.fullStream);
  if (error !== undefined) throw error;
  // finish 已到达：object 要么 resolve，要么以 NoObjectGeneratedError reject（原样上抛）。
  const object = await result.object;
  const [usage, providerMetadata] = await Promise.all([result.usage, result.providerMetadata]);
  return { object, usage, providerMetadata };
}
