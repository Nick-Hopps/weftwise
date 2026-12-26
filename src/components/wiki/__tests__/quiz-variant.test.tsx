// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { renderMarkdown } from '@/lib/markdown-client';
import { findQuoteRange } from '@/lib/highlight-range';
import { findSelectionBlockRange } from '@/lib/selection-text';
import { fnv1a } from '@/lib/stable-hash';

const api = vi.fn();
vi.mock('@/lib/api-fetch', () => ({ useApiFetch: () => api }));
const block = '> [!quiz] 测验\n> 能量单位是什么？';
const article = (subjectSlug = 'science') => renderMarkdown(block, undefined, {
  interactive: { pageSlug: 'unit', subjectSlug }, selectionBlocks: true,
});
const pick = (node: HTMLElement, attr: string) => {
  const el = node.querySelector<HTMLButtonElement>(attr);
  expect(el).toBeTruthy();
  return el!;
};
const quiz = { question: '举出另一种能量单位。', answer: '千瓦时' };
beforeEach(() => { api.mockReset(); });
afterEach(() => cleanup());

it('换题只在点击时发起，揭晓后自评，不存储题文或受活动主题影响', async () => {
  api.mockResolvedValueOnce(Response.json(quiz)).mockResolvedValueOnce(Response.json({ ok: true }));
  const screen = render(article());
  expect(api).not.toHaveBeenCalled();
  const trigger = pick(screen.container, '[data-quiz-variant]');
  fireEvent.click(trigger);
  fireEvent.click(trigger);
  await screen.findByText(quiz.question);
  expect(api).toHaveBeenCalledTimes(1);
  const request = JSON.parse(api.mock.calls[0][1].body);
  expect(request).toEqual({ subjectSlug: 'science', pageSlug: 'unit', blockStart: 0, blockEnd: block.length, fingerprint: fnv1a(block) });
  expect(screen.queryByText(quiz.answer)).toBeNull();
  const pane = screen.container.querySelector<HTMLElement>('[data-practice]')!;
  expect(pane.querySelector('[data-quiz-grade]')).toBeNull();
  fireEvent.click(pick(pane, '[data-quiz-reveal]'));
  expect(screen.getByText(quiz.answer)).toBeTruthy();
  const correct = pick(pane, '[data-quiz-grade="correct"]');
  fireEvent.click(correct);
  fireEvent.click(correct);
  await waitFor(() => expect(pane.querySelector('[data-quiz-grade]')).toBeNull());
  expect(api).toHaveBeenCalledTimes(2);
  expect(api.mock.calls[1][0]).toBe('/api/evidence');
  expect(JSON.parse(api.mock.calls[1][1].body)).toMatchObject({
    subjectSlug: 'science', slug: 'unit', kind: 'quiz-correct', detail: { questionFingerprint: expect.stringMatching(/^[a-f0-9]{8}$/) },
    anchor: 'variant:' + screen.container.querySelector('[data-quiz-id]')?.getAttribute('data-quiz-id') + ':' + fnv1a(quiz.question),
  });
  expect(api.mock.calls[1][1].body).not.toContain(quiz.question);
});

it('失败可以重试，切页中断在途请求，迟到的答案不会进入另一主题', async () => {
  let done!: (v: Response) => void;
  api.mockResolvedValueOnce(new Response('', { status: 502 })).mockReturnValueOnce(new Promise(r => { done = r; }));
  const screen = render(article());
  fireEvent.click(pick(screen.container, '[data-quiz-variant]'));
  await screen.findByRole('alert');
  fireEvent.click(pick(screen.container, '[data-quiz-variant]'));
  const signal = api.mock.calls[1][1].signal;
  screen.rerender(article('elsewhere'));
  expect(signal.aborted).toBe(true);
  done(Response.json(quiz));
  await Promise.resolve();
  expect(screen.queryByText(quiz.question)).toBeNull();
});

it('原题自评失败不显示已记录，重试保留原锚点与主题', async () => {
  api.mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(Response.json({ ok: true }));
  const screen = render(article());
  fireEvent.click(pick(screen.container, '[data-quiz-grade="wrong"]'));
  await screen.findByRole('alert');
  fireEvent.click(pick(screen.container, '[data-quiz-grade="wrong"]'));
  await waitFor(() => expect(screen.container.querySelector('[data-quiz-grade]')).toBeNull());
  const payload = JSON.parse(api.mock.calls[1][1].body);
  expect(payload.subjectSlug).toBe('science');
  expect(payload.anchor).toMatch(/^[a-f0-9]{8}$/);
  expect(payload.kind).toBe('quiz-wrong');
});

it('保存自评与换题互斥，保存失败仍有重试入口', async () => {
  let finish!: (v: Response) => void;
  api.mockResolvedValueOnce(Response.json(quiz))
    .mockReturnValueOnce(new Promise(r => { finish = r; }))
    .mockReturnValueOnce(new Promise(() => {}));
  const screen = render(article());
  const trigger = pick(screen.container, '[data-quiz-variant]');
  fireEvent.click(trigger);
  await screen.findByText(quiz.question);
  const pane = screen.container.querySelector<HTMLElement>('[data-practice]')!;
  fireEvent.click(pick(pane, '[data-quiz-reveal]'));
  const grade = pick(pane, '[data-quiz-grade="correct"]');
  fireEvent.click(grade);
  expect(trigger.disabled).toBe(true);
  const prev = screen.getByRole('button', { name: 'Previous question' });
  expect(prev.hasAttribute('disabled')).toBe(true);
  fireEvent.click(trigger);
  expect(api).toHaveBeenCalledTimes(2);
  finish(new Response('', { status: 503 }));
  await screen.findByRole('alert');
  expect(grade.disabled).toBe(false);
  fireEvent.click(prev);
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Next question' }));
  expect(screen.getByRole('alert')).toBeTruthy();
  const retryGrade = pick(pane, '[data-quiz-grade="correct"]');
  expect(retryGrade.disabled).toBe(false);
  fireEvent.click(trigger);
  expect(retryGrade.disabled).toBe(true);
  expect(prev.hasAttribute('disabled')).toBe(true);
});

it('练习结果有明确反馈，仅提交一次原有证据', async () => {
  api.mockResolvedValue(Response.json({ ok: true }));
  const tree = render(article());
  expect(tree.container.querySelector('[data-callout-icon="quiz"]')?.getAttribute('data-label')).toBe(
    'Practice',
  );
  fireEvent.click(pick(tree.container, '[data-quiz-grade="correct"]'));
  const result = await tree.findByRole('status');
  expect(result.getAttribute('data-quiz-result')).toBe('correct');
  expect(api).toHaveBeenCalledTimes(1);
});

it('新题在同一张卡片内展示，前后翻题恢复各题的答案与自评，不再次请求', async () => {
  const source = '> [!quiz]\n> 能量单位是什么？\n>\n> ---\n>\n> 焦耳。';
  api.mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json(quiz))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  const screen = render(renderMarkdown(source, undefined, {
    interactive: { pageSlug: 'unit', subjectSlug: 'science' }, selectionBlocks: true,
  }));
  const card = screen.container.querySelector<HTMLElement>('[data-quiz-id]')!;
  expect(screen.queryByRole('button', { name: 'Previous question' })).toBeNull();
  fireEvent.click(pick(card, '[data-quiz-reveal]'));
  fireEvent.click(pick(card, '[data-quiz-grade="correct"]'));
  await waitFor(() => expect(card.querySelector('[data-quiz-result="correct"]')).toBeTruthy());
  fireEvent.click(pick(screen.container, '[data-quiz-variant]'));
  const question = await screen.findByText(quiz.question);
  expect(card.contains(question)).toBe(true);
  expect(screen.container.textContent).not.toContain('能量单位是什么？');
  expect(screen.container.textContent).not.toContain('焦耳。');
  expect(screen.queryByText(quiz.answer)).toBeNull();
  expect(card.querySelector('[data-quiz-result], [data-quiz-grade]')).toBeNull();
  const prev = screen.getByRole('button', { name: 'Previous question' });
  const next = screen.getByRole('button', { name: 'Next question' });
  expect(next.hasAttribute('disabled')).toBe(true);
  expect(card.textContent).toContain('2 / 2');
  fireEvent.click(pick(card, '[data-quiz-reveal]'));
  fireEvent.click(pick(card, '[data-quiz-grade="wrong"]'));
  await waitFor(() => expect(card.querySelector('[data-quiz-result="wrong"]')).toBeTruthy());
  fireEvent.click(prev);
  expect(prev.hasAttribute('disabled')).toBe(true);
  expect(card.textContent).toContain('1 / 2');
  expect(card.textContent).toContain('能量单位是什么？');
  expect(card.querySelector('[data-quiz-answer]')?.hasAttribute('hidden')).toBe(false);
  expect(card.querySelector('[data-quiz-result="correct"]')).toBeTruthy();
  expect(screen.queryByText(quiz.question)).toBeNull();
  fireEvent.click(next);
  expect(card.textContent).toContain(quiz.answer);
  expect(card.querySelector('[data-quiz-result="wrong"]')).toBeTruthy();
  expect(card.querySelector('[data-quiz-grade]')).toBeNull();
  expect(api).toHaveBeenCalledTimes(3);
});

it('从原题再次生成保留已有题目，失败不跳题，重试成功跳到末题', async () => {
  const third = { question: '哪种单位可以表示热量？', answer: '卡路里' };
  api.mockResolvedValueOnce(Response.json(quiz))
    .mockResolvedValueOnce(new Response('', { status: 502 }))
    .mockResolvedValueOnce(Response.json(third));
  const screen = render(article());
  const trigger = pick(screen.container, '[data-quiz-variant]');
  fireEvent.click(trigger);
  await screen.findByText(quiz.question);
  const prev = screen.getByRole('button', { name: 'Previous question' });
  const next = screen.getByRole('button', { name: 'Next question' });
  fireEvent.click(prev);
  fireEvent.click(trigger);
  await screen.findByRole('alert');
  expect(screen.container.textContent).toContain('能量单位是什么？');
  expect(screen.container.textContent).toContain('1 / 2');
  fireEvent.click(trigger);
  await screen.findByText(third.question);
  expect(screen.container.textContent).toContain('3 / 3');
  fireEvent.click(prev);
  expect(screen.getByText(quiz.question)).toBeTruthy();
  expect(screen.queryByText(quiz.answer)).toBeNull();
  fireEvent.click(next);
  expect(screen.getByText(third.question)).toBeTruthy();
  expect(api).toHaveBeenCalledTimes(3);
});

it('临时题不会获得原题的选区和高亮，返回原题后恢复正文锚点', async () => {
  api.mockResolvedValueOnce(Response.json(quiz));
  const screen = render(article());
  const card = screen.container.querySelector<HTMLElement>('[data-quiz-id]')!;
  expect(findQuoteRange(card, '能量单位', 0)?.toString()).toBe('能量单位');
  fireEvent.click(pick(screen.container, '[data-quiz-variant]'));
  const question = await screen.findByText(quiz.question);
  expect(findSelectionBlockRange(question, question)).toBeNull();
  expect(findQuoteRange(card, '能量单位', 0)).toBeNull();
  expect(card.getAttribute('data-md-block-start')).toBe('0');
  fireEvent.click(screen.getByRole('button', { name: 'Previous question' }));
  const original = card.querySelector('p');
  expect(findSelectionBlockRange(original, original)).toEqual({ blockStart: 0, blockEnd: block.length });
  expect(findQuoteRange(card, '能量单位', 0)?.toString()).toBe('能量单位');
});

it('同页各练习独立，等待生成时展开的原题答案也能恢复', async () => {
  const source = '> [!quiz]\n> 能量单位是什么？\n>\n> ---\n>\n> 焦耳。\n\n' + block;
  let finish!: (v: Response) => void;
  api.mockReturnValueOnce(new Promise(r => { finish = r; }));
  const screen = render(renderMarkdown(source, undefined, {
    interactive: { pageSlug: 'unit', subjectSlug: 'science' }, selectionBlocks: true,
  }));
  const [first, second] = screen.container.querySelectorAll<HTMLElement>('[data-quiz-id]');
  fireEvent.click(pick(first, '[data-quiz-variant]'));
  fireEvent.click(pick(first, '[data-quiz-reveal]'));
  expect(pick(first, '[data-quiz-grade="wrong"]').disabled).toBe(true);
  expect(pick(second, '[data-quiz-grade="wrong"]').disabled).toBe(false);
  finish(Response.json(quiz));
  await screen.findByText(quiz.question);
  expect(second.querySelector('[data-quiz-nav]')).toBeNull();
  expect(second.textContent).toContain('能量单位是什么？');
  fireEvent.click(screen.getByRole('button', { name: 'Previous question' }));
  expect(first.querySelector('[data-quiz-answer]')?.hasAttribute('hidden')).toBe(false);
  expect(pick(first, '[data-quiz-grade="wrong"]').disabled).toBe(false);
  expect(api).toHaveBeenCalledTimes(1);
});

it.each([
  '> [!quiz] 外题\n>\n> > [!quiz] 内题',
  '> [!quiz] 外题\n>\n> ---\n>\n> > [!quiz] 内题',
])('外题换题再返回，嵌套练习已保存的自评不会重置：%s', async source => {
  api.mockResolvedValueOnce(Response.json({ ok: true })).mockResolvedValueOnce(Response.json(quiz));
  const screen = render(renderMarkdown(source, undefined, {
    interactive: { pageSlug: 'unit', subjectSlug: 'science' }, selectionBlocks: true,
  }));
  const outer = screen.container.querySelector<HTMLElement>('[data-practice]')!;
  const reveal = outer.querySelector<HTMLButtonElement>('[data-quiz-reveal]');
  if (reveal) fireEvent.click(reveal);
  const inner = () => outer.querySelector<HTMLElement>('[data-quiz-id]')!;
  fireEvent.click(pick(inner(), '[data-quiz-grade="correct"]'));
  await waitFor(() => expect(inner().querySelector('[data-quiz-result="correct"]')).toBeTruthy());

  fireEvent.click(pick(outer, '[data-quiz-variant]'));
  await screen.findByText(quiz.question);
  expect(screen.queryByRole('status')).toBeNull();
  expect(findQuoteRange(outer, '内题', 0)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Previous question' }));
  expect(inner().querySelector('[data-quiz-result="correct"]')).toBeTruthy();
  expect(inner().querySelector('[data-quiz-grade]')).toBeNull();
  expect(screen.getByRole('status')).toBeTruthy();
  expect(api).toHaveBeenCalledTimes(2);
});
