// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MessageList } from '../message-list';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
const { load, ready } = vi.hoisted(() => {
  let ready!: () => void;
  const pending = new Promise<void>(resolve => { ready = resolve; });
  return { load: vi.fn(() => pending), ready };
});
vi.mock('@/lib/markdown-client', async () => {
  await load();
  return { renderMarkdown: (text: string) => <strong>{text}</strong> };
});
afterEach(cleanup);

it('载入工作台不执行 Markdown 模块，打开问答即预载，迟到模块只渲染当前会话', async () => {
  expect(load).not.toHaveBeenCalled();
  const list = render(<MessageList messages={[]} />);
  expect(list.getByRole('button', { name: 'What should I read first in this subject?' })).toBeTruthy();
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  list.rerender(<MessageList key="a" messages={[{ role: 'assistant', content: 'older reply' }]} />);
  expect(list.container.querySelector('[data-ask-ai-message-list]')?.getAttribute('aria-busy')).toBe('true');
  list.rerender(<MessageList key="b" messages={[{ role: 'assistant', content: 'current reply' }]} />);
  await act(async () => { ready(); });
  expect((await list.findByText('current reply')).tagName).toBe('STRONG');
  expect(list.container.querySelector('[aria-busy=true]')).toBeNull();
  expect(list.queryByText('older reply')).toBeNull();
  expect(load).toHaveBeenCalledOnce();
});
