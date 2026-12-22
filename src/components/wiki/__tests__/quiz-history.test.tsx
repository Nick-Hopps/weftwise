// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { renderMarkdown } from '@/lib/markdown-client';
import type { QuizInteractiveContext } from '@/components/wiki/quiz-block';

const api = vi.fn();
vi.mock('@/lib/api-fetch', () => ({ useApiFetch: () => api }));

const block = '> [!quiz] 测验\n> 能量单位是什么？';
const baseInteractive = (extra: Partial<QuizInteractiveContext> = {}): QuizInteractiveContext => ({
  pageSlug: 'unit',
  subjectSlug: 'science',
  ...extra,
});
const article = (extra: Partial<QuizInteractiveContext> = {}) =>
  renderMarkdown(block, undefined, {
    interactive: baseInteractive(extra),
    selectionBlocks: true,
  });
const pick = (node: ParentNode, attr: string) => {
  const el = node.querySelector<HTMLButtonElement>(attr);
  expect(el).toBeTruthy();
  return el!;
};

beforeEach(() => { api.mockReset(); });
afterEach(() => cleanup());

it('换题题干与答案按 Markdown 渲染公式和行内代码', async () => {
  const quiz = {
    question: '把 $E=mc^2$ 与 \\(a^2+b^2\\) 代入，单位是 `kWh` 吗？',
    answer: '参考答案含 **粗体** 与 $x_1$',
  };
  api.mockResolvedValueOnce(Response.json(quiz)).mockResolvedValueOnce(Response.json({ ok: true }));
  const screen = render(article());
  fireEvent.click(pick(screen.container, '[data-quiz-variant]'));
  const pane = screen.container.querySelector<HTMLElement>('[data-practice]')!;
  await waitFor(() => expect(pane.textContent).toContain('代入'));
  expect(pane.querySelector('.katex')).toBeTruthy();
  expect(pane.querySelector('code')?.textContent).toBe('kWh');
  expect(pane.textContent).not.toContain('$E=mc^2$');
  fireEvent.click(pick(pane, '[data-quiz-reveal]'));
  await waitFor(() => expect(pane.querySelector('strong')?.textContent).toBe('粗体'));
  expect(pane.querySelectorAll('.katex').length).toBeGreaterThanOrEqual(3);
});

it('原题按锚点与题干指纹回显最近一次自评，且不阻止再次自评或换题', async () => {
  const probe = render(renderMarkdown(block));
  const quizId = probe.container.querySelector('[data-quiz-id]')!.getAttribute('data-quiz-id')!;
  const fingerprint = probe.container.querySelector('[data-question-fingerprint]')?.getAttribute('data-question-fingerprint');
  cleanup();
  expect(fingerprint).toMatch(/^[0-9a-f]{8}$/);

  api.mockResolvedValueOnce(Response.json({ ok: true }));
  const screen = render(article({
    previousGrades: [
      { anchor: quizId, kind: 'quiz-correct', createdAt: '2026-12-21T10:00:00.000Z' },
      { anchor: quizId, kind: 'quiz-wrong', createdAt: '2026-12-20T10:00:00.000Z' },
    ],
  }));
  const history = screen.container.querySelector<HTMLElement>('[data-quiz-history]');
  expect(history?.getAttribute('data-quiz-history')).toBe('correct');
  expect(history?.textContent).toContain('Last self-grade: Correct');
  expect(history?.textContent).toContain('Dec 21, 2026');
  // 不影响本次重新自评与换题入口。
  expect(pick(screen.container, '[data-quiz-grade="correct"]').disabled).toBe(false);
  expect(pick(screen.container, '[data-quiz-variant]').disabled).toBe(false);
  fireEvent.click(pick(screen.container, '[data-quiz-grade="wrong"]'));
  await waitFor(() => expect(screen.container.querySelector('[data-quiz-grade]')).toBeNull());

  cleanup();
  const folded = render(article({
    previousGrades: [
      { anchor: 'nomatch', questionFingerprint: fingerprint!, kind: 'quiz-wrong', createdAt: '2026-12-19T10:00:00.000Z' },
    ],
  }));
  expect(folded.container.querySelector('[data-quiz-history]')?.getAttribute('data-quiz-history')).toBe('wrong');
  expect(folded.container.querySelector('[data-quiz-history]')?.textContent).toContain('Needs review');
});

it('带答案折叠的原题在揭晓前也显示历史自评', () => {
  const foldedBlock = '> [!quiz] 测验\n> 能量单位是什么？\n>\n> ---\n>\n> 焦耳。';
  const probe = render(renderMarkdown(foldedBlock));
  const quizId = probe.container.querySelector('[data-quiz-id]')!.getAttribute('data-quiz-id')!;
  cleanup();
  const screen = render(renderMarkdown(foldedBlock, undefined, {
    interactive: baseInteractive({
      previousGrades: [{ anchor: quizId, kind: 'quiz-correct', createdAt: '2026-12-21T10:00:00.000Z' }],
    }),
    selectionBlocks: true,
  }));
  const root = screen.container.querySelector('[data-quiz-id]')!;
  expect(root.querySelector('[data-quiz-history]')?.getAttribute('data-quiz-history')).toBe('correct');
  expect(root.querySelector('[data-quiz-reveal]')).toBeTruthy();
  expect(root.querySelector('[data-quiz-grade]')).toBeNull();
});

it('换题按变体锚点回显历史自评', async () => {
  const quiz = { question: '举出另一种能量单位。', answer: '千瓦时' };
  api.mockResolvedValueOnce(Response.json(quiz));
  const probe = render(renderMarkdown(block));
  const quizId = probe.container.querySelector('[data-quiz-id]')!.getAttribute('data-quiz-id')!;
  cleanup();
  const { fnv1a } = await import('@/lib/stable-hash');
  const screen = render(article({
    previousGrades: [
      { anchor: `variant:${quizId}:${fnv1a(quiz.question)}`, kind: 'quiz-wrong', createdAt: '2026-12-18T10:00:00.000Z' },
    ],
  }));
  fireEvent.click(pick(screen.container, '[data-quiz-variant]'));
  const pane = screen.container.querySelector<HTMLElement>('[data-practice]')!;
  await waitFor(() => expect(pane.textContent).toContain(quiz.question));
  fireEvent.click(pick(pane, '[data-quiz-reveal]'));
  expect(pane.querySelector('[data-quiz-history]')?.getAttribute('data-quiz-history')).toBe('wrong');
});

it('原题与变体的历史自评不按共享的父题指纹互相串显', async () => {
  const quiz = { question: '举出另一种能量单位。', answer: '千瓦时' };
  api.mockResolvedValueOnce(Response.json(quiz));
  const probe = render(renderMarkdown(block));
  const quizId = probe.container.querySelector('[data-quiz-id]')!.getAttribute('data-quiz-id')!;
  const fingerprint = probe.container.querySelector('[data-question-fingerprint]')?.getAttribute('data-question-fingerprint');
  cleanup();
  expect(fingerprint).toMatch(/^[0-9a-f]{8}$/);

  const withVariant = render(article({
    previousGrades: [
      { anchor: quizId, questionFingerprint: fingerprint!, kind: 'quiz-correct', createdAt: '2026-12-21T10:00:00.000Z' },
    ],
  }));
  fireEvent.click(pick(withVariant.container, '[data-quiz-variant]'));
  const pane = withVariant.container.querySelector<HTMLElement>('[data-practice]')!;
  await waitFor(() => expect(pane.textContent).toContain(quiz.question));
  fireEvent.click(pick(pane, '[data-quiz-reveal]'));
  expect(pane.querySelector('[data-quiz-history]')).toBeNull();
  cleanup();

  const { fnv1a } = await import('@/lib/stable-hash');
  const withVariantRecord = render(article({
    previousGrades: [
      { anchor: `variant:${quizId}:${fnv1a(quiz.question)}`, questionFingerprint: fingerprint!, kind: 'quiz-wrong', createdAt: '2026-12-21T10:00:00.000Z' },
    ],
  }));
  expect(withVariantRecord.container.querySelector('[data-quiz-history]')).toBeNull();
});

it('自评保存成功后触发 onRecorded，失败不触发', async () => {
  const onRecorded = vi.fn();
  api.mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(Response.json({ ok: true }));
  const screen = render(article({ onRecorded }));
  fireEvent.click(pick(screen.container, '[data-quiz-grade="wrong"]'));
  await screen.findByRole('alert');
  expect(onRecorded).not.toHaveBeenCalled();
  fireEvent.click(pick(screen.container, '[data-quiz-grade="wrong"]'));
  await waitFor(() => expect(screen.container.querySelector('[data-quiz-grade]')).toBeNull());
  expect(onRecorded).toHaveBeenCalledTimes(1);
});

it('编辑器预览不显示历史自评或判分', () => {
  const plain = render(renderMarkdown(block, undefined, { math: true }));
  expect(plain.container.querySelector('[data-quiz-grade]')).toBeNull();
  expect(plain.container.querySelector('[data-quiz-history]')).toBeNull();
});
