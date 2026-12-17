// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { renderMarkdown } from '@/lib/markdown-client';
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
  fireEvent.click(trigger);
  expect(api).toHaveBeenCalledTimes(2);
  finish(new Response('', { status: 503 }));
  await screen.findByRole('alert');
  expect(grade.disabled).toBe(false);
  fireEvent.click(trigger);
  expect(grade.disabled).toBe(true);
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
