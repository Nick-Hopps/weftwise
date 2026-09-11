/**
 * contradiction 复检 prompt 的正文预算分配与开窗。纯函数，零 I/O。
 *
 * 取代原先的固定每页上限 `MAX_SEMANTIC_PAGE_CHARS = 8_000`：那是个与实际页长脱节的
 * 拍脑袋值（本库常见页 10–25k 字，总预算 120k 却大量闲置），而且**从头截断**——
 * 修复落点常在正文结尾，恰好是被砍掉的那一头，复检因此系统性地看不到修复结果。
 */

/**
 * 在总预算内按 max-min 公平分配每页可用字符数：
 * 先给所有页均分，装得下的页把余量让给装不下的页，如此往复。
 * 结果保证「每页不超过自身长度」且「总和不超过 totalBudget」。
 */
export function allocatePageBudgets(
  lengths: number[],
  totalBudget: number,
): number[] {
  const budgets = new Array<number>(lengths.length).fill(0);
  if (lengths.length === 0) return budgets;
  if (totalBudget <= 0) return budgets;

  // 短页先分配：它释放出来的余量才能流向后面的长页。
  const order = lengths
    .map((length, index) => ({ length: Math.max(0, length), index }))
    .sort((left, right) => left.length - right.length);

  let remaining = totalBudget;
  let remainingPages = order.length;
  for (const { length, index } of order) {
    const share = Math.floor(remaining / remainingPages);
    const granted = Math.min(length, share);
    budgets[index] = granted;
    remaining -= granted;
    remainingPages -= 1;
  }
  return budgets;
}

export interface PageWindow {
  text: string;
  /** true 表示只给了片段，prompt 必须据此告知模型别把缺证据当已解决。 */
  truncated: boolean;
}

/**
 * 按预算裁剪单页正文：装得下给全文；装不下则以证据引文为中心开窗。
 *
 * 引文定位失败（contradiction 的修复往往就是改写那句话，复检时它已不在原文里）
 * 时退回从头截断，并照样标记 `truncated`——让模型按「证据不足返 residual」的既有
 * 纪律处理，而不是对着残缺正文猜。
 */
export function windowAroundQuote(
  content: string,
  quote: string | undefined,
  budget: number,
): PageWindow {
  if (budget <= 0) return { text: '', truncated: true };
  if (content.length <= budget) return { text: content, truncated: false };

  const quoteIndex = quote ? content.indexOf(quote) : -1;
  if (quoteIndex === -1) {
    return { text: content.slice(0, budget), truncated: true };
  }

  const padding = Math.max(0, Math.floor((budget - (quote?.length ?? 0)) / 2));
  const start = Math.min(
    Math.max(0, quoteIndex - padding),
    Math.max(0, content.length - budget),
  );
  return { text: content.slice(start, start + budget), truncated: true };
}
