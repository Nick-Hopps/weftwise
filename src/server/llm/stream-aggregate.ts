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
 *
 * error part 的上抛契约（2026-09-10 收窄，原为「一律原样上抛」）：
 * **Error 实例原样上抛；非 Error 载荷归一化成 Error 后上抛。**
 * SDK 对 `part.error` 不做类型保证——`@ai-sdk/openai` 与 `@ai-sdk/anthropic` 给裸对象、
 * `@ai-sdk/openai-compatible` 给裸字符串。而上面那个「与非流式一致」的前提恰恰是
 * 「载荷是 Error」：裸对象直抵下游会同时打瞎 summarizeGenerationError（返 `{}`）、
 * lint-service 的 `String(error)`（得 `[object Object]`）和 worker 的 isRetryableError
 * （`!(error instanceof Error)` 直接判死，瞬时网关故障零重试）。
 * 见 `docs/specs/2026-09-10-stream-error-normalization.md`。
 * - streamObject 的 finish 解析/校验失败不产生 error part，而是 reject `object` promise
 *   （NoObjectGeneratedError 携带 text/usage）——这条路径必须原样上抛，
 *   recoverStructuredOutput / schemaRetries 依赖 err.text。
 */
import type { LanguageModelUsage, ProviderMetadata } from 'ai';

// ---------------------------------------------------------------------------
// error part 载荷归一化
// ---------------------------------------------------------------------------

/** 序列化片段的长度上限：够装下典型网关错误体的头部，又不至于糊满一行 UI。 */
const PAYLOAD_SERIALIZATION_LIMIT = 500;
/** 主文案上限：openai-compatible 的载荷就是一整个字符串，网关可能塞一整页 HTML 错误页。 */
const HEAD_LIMIT = 300;

/**
 * 按字段名遮蔽的键（大小写不敏感）。`token` 必须裸配——`api_token` / `session_token` /
 * `csrf_token` 都是真凭证，靠枚举前缀一定会漏。用量计数的豁免不靠键名白名单，
 * 见 `isUsageTokenField`。
 */
const SENSITIVE_KEY_PATTERN =
  /(authorization|api[-_]?key|access[-_]?key|secret|password|passwd|^pwd$|cookie|credentials?|private[-_]?key|signature|session|jwt|token|^auth$|^key$)/i;

/**
 * 用量计数豁免：`total_tokens` / `maxTokens` / `cachedInputTokens` 是排障最需要的信息，
 * 遮掉等于为防泄露把诊断一起蒙上。判据是**复数 tokens 且值为数字**——用量一定是计数，
 * 凭证一定是字符串，靠类型区分比枚举键名可靠。
 */
function isUsageTokenField(key: string, value: unknown): boolean {
  return typeof value === 'number' && /tokens$/i.test(key);
}

/**
 * 值内联凭证的窄替换：键名遮蔽管不到「凭证写在一句话里」的形态
 *（`message: "... Authorization: Bearer sk-... rejected"`），而这正是最常见的回显方式。
 */
const INLINE_CREDENTIAL_PATTERN =
  /\b(Bearer\s+\S+|Basic\s+\S+|sk-[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/gi;

/**
 * 主文案脱敏 + 截断。凭证回显最常见的落点恰恰是文案本身，不能只管序列化片段。
 *
 * 导出供「把真实报错落进 job 事件 / result」的调用点复用（如 fix 语义复检）——
 * 凭证遮蔽的正则只能有一份，各写一份必然漏。
 */
export function sanitizeHead(text: string): string {
  const masked = text.replace(INLINE_CREDENTIAL_PATTERN, '***');
  return masked.length > HEAD_LIMIT ? `${masked.slice(0, HEAD_LIMIT)}…` : masked;
}

/**
 * 安全序列化：遮蔽敏感字段、处理循环引用。
 * 在错误处理路径上抛二次错误是最坏的形态，故 JSON.stringify 的失败必须被吃掉。
 */
function serializePayload(payload: unknown): string {
  // 只在**当前路径**（祖先链）上判环。用 WeakSet 只增不减会把 `{x: shared, y: shared}`
  // 这种非环的共享引用误标成 [Circular]，白丢一半诊断信息。
  // replacer 里的 `this` 是 value 所属的容器对象，据此回退到正确的祖先深度——
  // 因此这里必须是 function 而非箭头函数。
  const ancestors: unknown[] = [];
  try {
    const json = JSON.stringify(payload, function (this: unknown, key, value) {
      if (key && SENSITIVE_KEY_PATTERN.test(key) && !isUsageTokenField(key, value)) return '***';
      // 键名不敏感、值里却内联着凭证是常见形态（`message: "... Bearer sk-... rejected"`），
      // 只按键名遮蔽会让凭证从 message 字段整条漏进 job_events。
      if (typeof value === 'string') return value.replace(INLINE_CREDENTIAL_PATTERN, '***');
      if (value && typeof value === 'object') {
        while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) ancestors.pop();
        if (ancestors.includes(value)) return '[Circular]';
        ancestors.push(value);
      }
      return value;
    });
    if (json === undefined) return String(payload);
    return json.length > PAYLOAD_SERIALIZATION_LIMIT
      ? `${json.slice(0, PAYLOAD_SERIALIZATION_LIMIT)}…`
      : json;
  } catch (err) {
    return `<unserializable payload: ${err instanceof Error ? err.message : String(err)}>`;
  }
}

/**
 * 探测主文案。顺序依 SDK 各 provider 的实测形态而定（2026-09-10 查 node_modules）：
 * - `@ai-sdk/openai-compatible:526` enqueue 的是 `value.error.message`——**裸字符串**
 * - `@ai-sdk/openai:919` / `@ai-sdk/anthropic:3516` enqueue 的是 `value.error`——裸对象，
 *   且 SDK 已拆掉外层，故 `message` 在顶层而非 `payload.error.message`
 * 第三顺位留给未拆外层的 provider。
 */
function probeMessage(payload: unknown): string | undefined {
  if (typeof payload === 'string') return payload;
  if (!payload || typeof payload !== 'object') return undefined;

  const p = payload as Record<string, unknown>;
  if (typeof p.message === 'string') return p.message;

  const inner = p.error;
  if (typeof inner === 'string') return inner;
  if (inner && typeof inner === 'object') {
    const innerMessage = (inner as Record<string, unknown>).message;
    if (typeof innerMessage === 'string') return innerMessage;
  }
  return undefined;
}

/**
 * 把非 Error 的 error part 载荷包成 Error，原载荷挂 `cause`。
 *
 * 为什么序列化片段必须拼进 `message` 而不能只挂 `cause`：`worker.ts::isRetryableError`
 * 的判定是 `` `${error.message} ${causeText}` `` 关键字匹配，而 `causeText` 只认
 * `string | Error` 两种 cause——裸对象挂在 cause 上它看不见。状态码常只出现在
 * `code` / `type` / `statusCode` 里（anthropic 干脆不给状态码，只有 `type`），
 * 不兜底序列化，重试判定就还是瞎的。
 */
export function normalizeStreamErrorPayload(payload: unknown): Error {
  const probed = probeMessage(payload);
  const serialized = serializePayload(payload);
  const head = probed ? sanitizeHead(probed) : 'stream error part with non-Error payload';
  const error = new Error(`${head} (payload: ${serialized})`, { cause: payload });
  error.name = 'StreamErrorPartError';
  return error;
}

/** SSE 可以立即展示增量，但只能在 SDK 明确成功结束后保存回答。 */
export async function* checkedTextStream<T extends { type: string; error?: unknown; finishReason?: string }>(
  stream: AsyncIterable<T>,
): AsyncGenerator<T> {
  let finished = false;
  for await (const part of stream) {
    if (part.type === 'abort') throw new Error('生成超时或已取消');
    if (part.type === 'error') {
      throw part.error instanceof Error ? part.error : normalizeStreamErrorPayload(part.error);
    }
    if (part.type === 'finish') {
      if (part.finishReason === 'error') throw new Error('生成失败');
      finished = true;
    }
    yield part;
  }
  if (!finished) throw new Error('生成中断，未收到结束事件');
}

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
      if (part.error === undefined || part.error === null) {
        firstError = new Error('stream error part without error payload');
      } else if (part.error instanceof Error) {
        firstError = part.error;
      } else {
        // 非 Error 载荷（裸对象 / 裸字符串）归一化后再上抛，否则下游全瞎——见函数注释。
        firstError = normalizeStreamErrorPayload(part.error);
      }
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
