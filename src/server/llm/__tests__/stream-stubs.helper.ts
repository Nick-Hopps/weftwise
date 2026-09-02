/**
 * 测试专用：构造 streamText / streamObject 返回值形状的最小替身。
 * 语义对齐真实 SDK（ai@5）：
 * - 流中途错误只作为 fullStream 的 `{type:'error'}` part 出现；
 *   真实 SDK 中 text 等 promise 在零 step 时以 NoOutputGeneratedError reject、
 *   ≥1 step 时甚至正常 resolve 半截结果——替身用 hang() 是更严格的形态
 *   （聚合层若误 await 这些 promise 会直接挂死暴露问题，而非静默通过）；
 * - streamObject 的解析/校验失败通过 object promise reject 暴露（rejectWith）。
 */

function hang<T>(): Promise<T> {
  return new Promise<T>(() => {});
}

export function streamTextResultStub(v: {
  text?: string;
  usage?: unknown;
  totalUsage?: unknown;
  providerMetadata?: unknown;
  /** 流内 error part：模拟网络/工具循环中途失败。 */
  error?: unknown;
  /** 在流被消费时执行（模拟 SDK 驱动工具 execute，如 finish 捕获）。 */
  drive?: () => Promise<void>;
}) {
  const errored = v.error !== undefined;
  return {
    fullStream: (async function* () {
      if (v.drive) await v.drive();
      if (errored) yield { type: 'error', error: v.error };
      else yield { type: 'finish' };
    })(),
    text: errored ? hang<string>() : Promise.resolve(v.text ?? ''),
    usage: errored ? hang() : Promise.resolve(v.usage ?? {}),
    totalUsage: errored ? hang() : Promise.resolve(v.totalUsage ?? v.usage ?? {}),
    providerMetadata: errored ? hang() : Promise.resolve(v.providerMetadata),
  };
}

export function streamObjectResultStub(v: {
  object?: unknown;
  /** object promise reject（模拟 NoObjectGeneratedError：解析/校验失败，err 上带 text/usage）。 */
  rejectWith?: unknown;
  usage?: unknown;
  providerMetadata?: unknown;
  /** 流内 error part（网络类失败，object 永不 settle）。 */
  error?: unknown;
}) {
  const errored = v.error !== undefined;
  return {
    fullStream: (async function* () {
      if (errored) yield { type: 'error', error: v.error };
      else yield { type: 'finish' };
    })(),
    // lazy getter：避免 reject 的 promise 在被 await 前触发 unhandled rejection
    get object() {
      if (errored) return hang();
      return v.rejectWith !== undefined ? Promise.reject(v.rejectWith) : Promise.resolve(v.object);
    },
    usage: errored ? hang() : Promise.resolve(v.usage ?? {}),
    providerMetadata: errored ? hang() : Promise.resolve(v.providerMetadata),
  };
}
