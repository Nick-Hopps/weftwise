import { expect, it } from 'vitest';
import { joinConcurrent, mapConcurrent, runConcurrent } from '../concurrency';

it('有空位就继续派发，结果保序且不丢值为 undefined 的项', async () => {
  const started: unknown[] = [];
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  const result = mapConcurrent(['a', undefined, 'c'], 2, async (item, i) => {
    started.push(item);
    if (i === 0) await slow;
    if (i === 2) release();
    return item;
  });
  expect(started).toEqual(['a', undefined]);
  expect(await result).toEqual(['a', undefined, 'c']);
  expect(await mapConcurrent([], 2, async () => 'unused')).toEqual([]);
});

it('停发后等待在途项，尚在排队的操作可在真正发出请求前检查，次生异常不覆盖首错', async () => {
  let next = 0;
  const first = new Error('first');
  let drained = false;
  await expect(runConcurrent(2, () => next++, async (index, checkStopped) => {
    if (!index) throw first;
    await Promise.resolve();
    expect(checkStopped).toThrow(first);
    drained = true;
    throw new Error('second');
  })).rejects.toBe(first);
  expect(drained).toBe(true);
  expect(next).toBe(2);
});

it('无效上限不静默跳过工作', async () => {
  await expect(mapConcurrent([1], 0, async () => 1)).rejects.toThrow(RangeError);
});

it('并行准备的任一输入失败，也要等其他输入退出', async () => {
  const done: string[] = [];
  const error = new Error('broken');
  let finish!: () => void;
  const other = new Promise<void>(resolve => { finish = resolve; });
  const result = joinConcurrent([Promise.reject(error), other]).catch(e => { done.push('reported'); return e; });
  await new Promise(resolve => setImmediate(resolve));
  expect(done).toEqual([]);
  finish();
  expect(await result).toBe(error);
  expect(done).toEqual(['reported']);
});
