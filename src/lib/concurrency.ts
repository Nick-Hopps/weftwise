/**
 * 从就绪队列同步取一项，完成后再取。某项失败就停发，等已启动的工作结算后抛首错。
 * 暂无就绪项时该执行者退出。若任务会解锁下一项，由完成该任务的执行者继续取。
 */
export async function runConcurrent<T>(
  limit: number,
  take: () => T | undefined,
  run: (item: T, checkStopped: () => void, stop: (error: unknown) => void) => Promise<void>,
): Promise<void> {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('Invalid concurrency limit');
  let failure: { error: unknown } | undefined;
  // 有些任务在 finally 释放额度时会同步唤醒等待者，需要先标记失败。
  const stop = (error: unknown) => { failure ??= { error }; };
  const checkStopped = () => {
    if (failure) throw failure.error;
  };
  async function worker() {
    try {
      while (!failure) {
        const item = take();
        if (item === undefined) return;
        await run(item, checkStopped, stop);
      }
    } catch (error) {
      stop(error);
    }
  }
  await Promise.all(Array.from({ length: limit }, worker));
  checkStopped();
}

/** 有界并行处理独立输入，按输入顺序返回。单项可降级时由调用方在回调中处理。 */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number, checkStopped: () => void) => Promise<R>,
): Promise<R[]> {
  if (!items.length) return [];
  const results = new Array<R>(items.length);
  let next = 0;
  await runConcurrent(
    Math.min(limit, items.length),
    () => next < items.length ? next++ : undefined,
    async (index, checkStopped) => { results[index] = await fn(items[index], index, checkStopped); },
  );
  return results;
}

/** 固定数量的异构步骤共享同一轮次。报错后也等其他步骤退出，避免旧轮次继续改动任务。 */
export async function joinConcurrent<T extends readonly unknown[] | []>(
  pending: T,
): Promise<{ -readonly [P in keyof T]: Awaited<T[P]> }> {
  try {
    return await Promise.all(pending);
  } catch (error) {
    await Promise.allSettled(pending);
    throw error;
  }
}
