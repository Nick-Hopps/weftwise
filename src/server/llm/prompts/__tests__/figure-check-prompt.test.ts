import { describe, it, expect } from 'vitest';
import { createOpenAI } from '@ai-sdk/openai';
import { streamObject } from 'ai';
import {
  FIGURE_CHECK_SYSTEM_PROMPT,
  FigureCheckSchema,
  buildFigureCheckUserPrompt,
  figureCheckVerdict,
} from '../figure-check-prompt';
import { buildStructuredUserMessages } from '../../provider-registry';

const ITEMS = ['一张横向的吉他指板示意图。', '三个实心圆点，圆点内写「C」。'];

describe('buildFigureCheckUserPrompt', () => {
  it('规格按 1 起编号逐条列出', () => {
    expect(buildFigureCheckUserPrompt(ITEMS)).toBe(
      ['Specification:', '1. 一张横向的吉他指板示意图。', '2. 三个实心圆点，圆点内写「C」。'].join('\n'),
    );
  });
});

describe('FIGURE_CHECK_SYSTEM_PROMPT —— T0b 定稿的合并判据', () => {
  it.each([
    'Do NOT assume the image matches the specification',
    'centre is clearly inside that one cell',
    'that line passes through the body of the element',
    'every quoted string must appear exactly as written',
    'Treat full-width and half-width forms of the same punctuation',
    'is NOT satisfied if that thing is visible anywhere',
    'pass is true only if every item is satisfied',
  ])('包含判据：%s', (phrase) => {
    expect(FIGURE_CHECK_SYSTEM_PROMPT).toContain(phrase);
  });
});

describe('figureCheckVerdict', () => {
  const ok = { items: [{ index: 1, satisfied: true, note: '' }, { index: 2, satisfied: true, note: '' }], extras: [], pass: true };

  it('pass 为真、条目数一致、每条都满足才算通过', () => {
    expect(figureCheckVerdict(FigureCheckSchema.parse(ok), ITEMS)).toEqual({ ok: true, problems: [] });
  });

  it('有条目不满足：不通过，问题里带上原条目与模型看到的情况', () => {
    const r = { ...ok, pass: false, items: [ok.items[0], { index: 2, satisfied: false, note: '只有两个圆点' }] };
    expect(figureCheckVerdict(r, ITEMS)).toEqual({
      ok: false,
      problems: ['2. 三个实心圆点，圆点内写「C」。 — 只有两个圆点'],
    });
  });

  it('模型说 pass 但有条目不满足：以条目为准，不通过', () => {
    const r = { ...ok, pass: true, items: [ok.items[0], { index: 2, satisfied: false, note: '' }] };
    const verdict = figureCheckVerdict(r, ITEMS);
    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toEqual(['2. 三个实心圆点，圆点内写「C」。']);
  });

  it('条目数与规格对不上：不通过', () => {
    const r = { ...ok, items: [ok.items[0]] };
    const verdict = figureCheckVerdict(r, ITEMS);
    expect(verdict.ok).toBe(false);
    expect(verdict.problems[0]).toContain('1');
    expect(verdict.problems[0]).toContain('2');
  });

  it('每条都满足但 pass 为假：不通过', () => {
    expect(figureCheckVerdict({ ...ok, pass: false }, ITEMS).ok).toBe(false);
  });
});

describe('带图片的结构化请求确实把图片发出去', () => {
  // 真实 provider model + 捕获式 fetch（同 responses-tool-loop-shape.test.ts 的手法）：
  // 锁的是 buildStructuredUserMessages 产出的消息形态经 SDK 转换后图片仍在请求体里。
  it('openai Responses 请求体里出现 input_image', async () => {
    let body: { input?: Array<{ role?: string; content?: Array<{ type?: string }> }> } | undefined;
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      throw new Error('__CAPTURED__');
    }) as unknown as typeof fetch;
    const p = createOpenAI({ apiKey: 'sk-test', baseURL: 'http://127.0.0.1:1/v1', fetch: fetchImpl });
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
    try {
      const r = streamObject({
        model: p('gpt-6.2-sol'),
        schema: FigureCheckSchema,
        system: FIGURE_CHECK_SYSTEM_PROMPT,
        messages: buildStructuredUserMessages(buildFigureCheckUserPrompt(ITEMS), [{ data: png, mediaType: 'image/png' }]),
        maxRetries: 0,
        onError: () => {},
      });
      for await (const part of r.fullStream) void part;
    } catch { /* 捕获后即抛，预期 */ }

    const user = body?.input?.find((m) => m.role === 'user');
    expect(user?.content?.map((c) => c.type)).toEqual(['input_text', 'input_image']);
  });
});
