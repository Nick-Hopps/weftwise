import { describe, expect, it } from 'vitest';
import {
  computeCapacity,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_FULL_RERANK_LIMIT,
  RETRIEVAL_CANDIDATE_CAP,
} from '../capacity';

const base = {
  maxTokens: 8192,
  fixedPromptTokens: 1000,
  fullItemTokens: [80, 80, 80, 80],
  titleItemTokens: [20, 20, 20, 20],
  slugTokens: [8, 8, 8, 8],
};

describe('computeCapacity', () => {
  it('缺省 contextWindow=32k、fullRerankLimit=80；三者取最小', () => {
    expect(DEFAULT_CONTEXT_WINDOW).toBe(32_000);
    expect(DEFAULT_FULL_RERANK_LIMIT).toBe(80);
    // 输入预算 32000-8192-1000=22808，/80 → 285；输出 8192*0.8/8 → 819；质量上限 80
    const cap = computeCapacity(base);
    expect(cap.n).toBe(80);
    // 标题全景无质量上限：22808/20 → 1140；输出不约束 placements
    expect(cap.nTitle).toBe(1140);
    expect(cap.k).toBe(RETRIEVAL_CANDIDATE_CAP);
    expect(cap.inputBudget).toBe(22808);
    // 输出 8192*0.8/30 → 218，封顶 40
    expect(cap.placementCap).toBe(40);
  });

  it('输入预算成为瓶颈', () => {
    const cap = computeCapacity({ ...base, contextWindow: 16_000, fullRerankLimit: 1000 });
    // 16000-8192-1000=6808，/80 → 85
    expect(cap.n).toBe(85);
  });

  it('输出预算成为瓶颈（整体重排要输出整份清单）', () => {
    const cap = computeCapacity({ ...base, maxTokens: 400, contextWindow: 200_000, fullRerankLimit: 1000 });
    // 400*0.8/8 → 40
    expect(cap.n).toBe(40);
  });

  it('fullRerankLimit 覆盖生效', () => {
    expect(computeCapacity({ ...base, fullRerankLimit: 10 }).n).toBe(10);
  });

  it('contextWindow 不足以容纳输出与固定指令时全部为 0', () => {
    const cap = computeCapacity({ ...base, contextWindow: 9000 });
    expect(cap).toEqual({ n: 0, nTitle: 0, k: 0, inputBudget: 0, placementCap: 0 });
  });

  it('空条目时按 1 token/篇兜底，不除零', () => {
    const cap = computeCapacity({ ...base, fullItemTokens: [], titleItemTokens: [], slugTokens: [] });
    expect(cap.n).toBe(80);
    expect(Number.isFinite(cap.nTitle)).toBe(true);
  });
});
