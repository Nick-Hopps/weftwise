// src/server/agents/runtime/budget.ts
import type { AgentBudget, BudgetReservation, BudgetTracker, RunStepTracker } from '../types';

export class BudgetExceededError extends Error {
  constructor(
    public readonly limit: 'maxSteps' | 'maxTokensPerJob',
    public readonly actual: number,
    public readonly cap: number,
  ) {
    super(`Agent budget exceeded: ${limit}=${actual}/${cap}`);
    this.name = 'BudgetExceededError';
  }
}

interface Waiter {
  estimated: number;
  resolve: (handle: { estimated: number }) => void;
  reject: (err: Error) => void;
}

/**
 * job 级预算：token 总量（step 防护见 createRunStepTracker，作用域是单 agent 实例）。
 *
 * T1.5：并发 fanout（N 页同时跑）会让所有并发实例在任何一页记账前都通过 assertWithin
 * 闸门，并行度直接击穿 maxTokensPerJob。补预扣机制——`reserve(estimated)` 在实例启动前
 * 占住额度，`settle(handle, actual)` 在实例结束（成功或失败）后释放预留；不变式：
 * 任意时刻 `tokensUsed(已确定消费) + reserved(在飞预留) <= maxTokensPerJob`。
 *
 * settle 的 `actual` 参数不会再次写入 tokensUsed。逐步调用 chargeTokens(n, handle) 时
 * 已把本项预留转成实耗，settle 只负责把剩余预留从 reserved 里退回、腾出空间
 * 给排队者。保留 actual 形参是为了让调用方语义清晰（失败/跳过时显式传 0），并为将来
 * 需要在 tracker 内部直接记账的调用方留出口子。
 */
export function createBudgetTracker(budget: AgentBudget): BudgetTracker {
  let tokensUsed = 0;
  let reserved = 0;
  const queue: Waiter[] = [];
  const remaining = new WeakMap<BudgetReservation, number>();

  function allocate(estimated: number): BudgetReservation {
    const handle = { estimated };
    remaining.set(handle, estimated);
    reserved += estimated;
    return handle;
  }

  function pump(): void {
    while (queue.length > 0) {
      const head = queue[0];
      if (tokensUsed + reserved + head.estimated <= budget.maxTokensPerJob) {
        queue.shift();
        head.resolve(allocate(head.estimated));
        continue;
      }
      if (reserved === 0) {
        // 没有其他在飞预留会再释放容量了——这是终态，排队者永远等不到，全部拒绝。
        while (queue.length > 0) {
          const w = queue.shift()!;
          w.reject(new BudgetExceededError('maxTokensPerJob', tokensUsed + w.estimated, budget.maxTokensPerJob));
        }
        return;
      }
      return;
    }
  }

  return {
    chargeTokens(n, handle) {
      const actual = Math.max(0, n | 0);
      tokensUsed += actual;
      if (!handle) return;
      const left = remaining.get(handle) ?? 0;
      const covered = Math.min(left, actual);
      remaining.set(handle, left - covered);
      reserved -= covered;
    },
    assertWithin(handle, pending = 0) {
      // 允许用本项预留启动下一步，不得挤占其他页。实际用尽与超限均须停止。
      const free = budget.maxTokensPerJob - tokensUsed - reserved;
      const own = handle ? remaining.get(handle) ?? 0 : 0;
      if (free < 0 || free + own <= pending) {
        // 待结算用量先抵扣自己的预留，不能再扣一次，也不能占用其他页。
        const actual = tokensUsed + reserved + Math.max(0, pending - own);
        throw new BudgetExceededError('maxTokensPerJob', actual, budget.maxTokensPerJob);
      }
    },
    get tokensUsed() { return tokensUsed; },
    reserve(estimated) {
      const amount = Math.max(0, estimated | 0);
      // 即便当下零并发（无其他预留）也放不进总预算——等待也无解，立即拒绝，不排队死等。
      if (tokensUsed + amount > budget.maxTokensPerJob) {
        return Promise.reject(new BudgetExceededError('maxTokensPerJob', tokensUsed + amount, budget.maxTokensPerJob));
      }
      if (tokensUsed + reserved + amount <= budget.maxTokensPerJob) {
        return Promise.resolve(allocate(amount));
      }
      return new Promise((resolve, reject) => {
        queue.push({ estimated: amount, resolve, reject });
      });
    },
    settle(handle) {
      reserved -= remaining.get(handle) ?? 0;
      remaining.delete(handle);
      pump();
    },
  };
}

/** 同一页的大纲、逐节、配图等可混用不同模型。统一在子上下文抵扣预留，读取全局实耗。 */
export function withReservation(budget: BudgetTracker, handle: BudgetReservation): BudgetTracker {
  return {
    chargeTokens: (n, reservation = handle) => budget.chargeTokens(n, reservation),
    assertWithin: (reservation = handle, pending) => budget.assertWithin(reservation, pending),
    get tokensUsed() { return budget.tokensUsed; },
    reserve: n => budget.reserve(n),
    settle: (reservation, actual) => budget.settle(reservation, actual),
  };
}

/** 单 agent 实例的 step 计数器；map/fanout 实例数量是确定性的，不受此限制。 */
export function createRunStepTracker(maxSteps: number): RunStepTracker {
  let stepCount = 0;
  return {
    chargeStep() {
      stepCount += 1;
      // 允许恰好 maxSteps 步，第 maxSteps+1 步抛出（error 中 actual>cap 表示越界的那次尝试）。
      if (stepCount > maxSteps) {
        throw new BudgetExceededError('maxSteps', stepCount, maxSteps);
      }
    },
    get stepCount() { return stepCount; },
  };
}
