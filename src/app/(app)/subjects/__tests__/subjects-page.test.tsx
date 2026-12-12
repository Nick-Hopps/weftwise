// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/components/i18n-provider';
import SubjectsPage from '../page';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('主题读取失败与空列表分开，允许在原地重试', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: 'unavailable' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json([
      { id: 'a', name: '计算机网络', slug: 'network', pageCount: 23, augmentationLevel: 'standard' },
    ]));
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="zh-CN"><SubjectsPage /></I18nProvider>
    </QueryClientProvider>,
  );
  expect((await screen.findByRole('alert')).textContent).toContain('无法加载主题');
  expect(screen.queryByText('还没有主题')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(await screen.findByText('计算机网络')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});
