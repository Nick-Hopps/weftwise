import { describe, expect, it } from 'vitest';
import {
  allocatePageBudgets,
  windowAroundQuote,
} from '../fix-semantic-prompt-budget';

describe('allocatePageBudgets', () => {
  it('总预算装得下时每页都拿到全文', () => {
    expect(allocatePageBudgets([100, 200, 300], 10_000)).toEqual([100, 200, 300]);
  });

  it('装不下时按 max-min 公平分配，小页的余量让给大页', () => {
    // 公平份额 100/页；第一页只要 10，余量流向后两页。
    const budgets = allocatePageBudgets([10, 500, 500], 300);
    expect(budgets[0]).toBe(10);
    expect(budgets[1]).toBe(145);
    expect(budgets[2]).toBe(145);
    expect(budgets.reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(300);
  });

  it('单页独占全部预算', () => {
    expect(allocatePageBudgets([9_718], 120_000)).toEqual([9_718]);
    expect(allocatePageBudgets([200_000], 120_000)).toEqual([120_000]);
  });

  it('绝不超发：任意分配之和不超过总预算', () => {
    const lengths = [1, 2, 3, 50_000, 80_000, 7, 120_000];
    const budgets = allocatePageBudgets(lengths, 120_000);
    expect(budgets.reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(120_000);
    budgets.forEach((budget, index) => {
      expect(budget).toBeLessThanOrEqual(lengths[index]);
      expect(budget).toBeGreaterThanOrEqual(0);
    });
  });

  it('空输入与零/负预算不抛错', () => {
    expect(allocatePageBudgets([], 1_000)).toEqual([]);
    expect(allocatePageBudgets([100, 100], 0)).toEqual([0, 0]);
    expect(allocatePageBudgets([100, 100], -5)).toEqual([0, 0]);
  });
});

describe('windowAroundQuote', () => {
  const body = `${'前'.repeat(500)}【判据句】${'后'.repeat(500)}`;

  it('预算装得下整页时原样返回，不标截断', () => {
    expect(windowAroundQuote('短正文', '判据', 1_000))
      .toEqual({ text: '短正文', truncated: false });
  });

  it('装不下时以 quote 为中心开窗，窗口必须包含 quote', () => {
    const result = windowAroundQuote(body, '【判据句】', 200);

    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(200);
    expect(result.text).toContain('【判据句】');
  });

  // D5：contradiction 的修复往往就是改写证据那句话，复检时 quote 已经找不到了。
  // 这时退回从头装并标 truncated，让模型按「证据不足返 residual」的纪律走，而不是瞎猜。
  it('quote 定位不到时退回从头截断并标记', () => {
    const result = windowAroundQuote(body, '这句已经被改写掉了', 200);

    expect(result).toEqual({ text: body.slice(0, 200), truncated: true });
  });

  it('quote 缺失（旧快照无 evidence）时同样退回从头截断', () => {
    const result = windowAroundQuote(body, undefined, 200);

    expect(result).toEqual({ text: body.slice(0, 200), truncated: true });
  });

  it('quote 在开头或结尾时窗口不越界', () => {
    const head = windowAroundQuote(body, '前前前', 200);
    expect(head.text.length).toBeLessThanOrEqual(200);
    expect(head.text).toContain('前前前');

    const tailBody = `${'前'.repeat(500)}【结尾句】`;
    const tail = windowAroundQuote(tailBody, '【结尾句】', 200);
    expect(tail.text.length).toBeLessThanOrEqual(200);
    expect(tail.text).toContain('【结尾句】');
  });

  it('quote 比预算还长时至少从 quote 起始处开窗', () => {
    const result = windowAroundQuote(body, '【判据句】', 3);
    expect(result.text.length).toBe(3);
    expect(result.truncated).toBe(true);
  });

  it('预算为零或负时返回空串', () => {
    expect(windowAroundQuote(body, '【判据句】', 0))
      .toEqual({ text: '', truncated: true });
    expect(windowAroundQuote(body, '【判据句】', -1))
      .toEqual({ text: '', truncated: true });
  });
});
