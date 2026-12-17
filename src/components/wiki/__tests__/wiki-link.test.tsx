// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import WikiLink from '../wiki-link';
import { useUIStore } from '@/stores/ui-store';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function open(slug: string, subjectSlug?: string) {
  return (
    <p>
      <WikiLink href={'/wiki/' + slug} slug={slug} subjectSlug={subjectSlug}>
        Concept
      </WikiLink>
    </p>
  );
}

it('焦点预览在正文外安全显示真实摘要，Esc 关闭，保留链接语义', async () => {
  const fetch = vi.fn().mockResolvedValue(
    Response.json({
      title: 'Target',
      subjectName: 'Books',
      summary: '<img src=x>',
      tags: ['Math'],
      relatedCount: 3,
    }),
  );
  vi.stubGlobal('fetch', fetch);
  const tree = render(open('focus', 'books'));
  const link = screen.getByRole('link');
  fireEvent.focus(link);
  const tooltip = await screen.findByRole('tooltip');
  await screen.findByText('<img src=x>');
  expect(tooltip.textContent).toContain('Books');
  expect(tooltip.textContent).toContain('Math');
  expect(tooltip.querySelector('img')).toBeNull();
  expect(tree.container.querySelector('p')!.textContent).toBe('Concept');
  expect(link.getAttribute('aria-describedby')).toBe(tooltip.id);
  expect(link.getAttribute('href')).toBe('/wiki/focus');
  expect(fetch.mock.calls[0][0]).toContain('view=preview');
  expect(fetch.mock.calls[0][0]).toContain('s=books');
  fireEvent.keyDown(link, { key: 'Escape' });
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('掠过不取数据，350ms 后才加载，切换主题取消并忽略迟到响应', async () => {
  vi.useFakeTimers();
  let done!: (response: Response) => void;
  const fetch = vi
    .fn()
    .mockReturnValueOnce(
      new Promise((resolve) => {
        done = resolve;
      }),
    )
    .mockResolvedValueOnce(Response.json({ title: 'New page', summary: 'New' }));
  vi.stubGlobal('fetch', fetch);
  render(open('same'));
  const link = screen.getByRole('link');
  fireEvent.mouseEnter(link.parentElement!);
  await act(() => vi.advanceTimersByTimeAsync(340));
  expect(fetch).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(15));
  expect(fetch).toHaveBeenCalledTimes(1);
  act(() => useUIStore.setState({ currentSubjectSlug: 'fresh' }));
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => {
    done(Response.json({ title: 'Old page' }));
  });
  expect(screen.queryByText('Old page')).toBeNull();
  await act(async () => {
    fireEvent.focus(link);
  });
  expect(screen.getByText('New page')).toBeTruthy();
  expect(fetch.mock.calls[1][0]).toContain('s=fresh');
});

it('预览失败可再次请求，成功短时缓存，滚动后收起', async () => {
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({ title: 'Recovered', summary: 'Summary' }));
  vi.stubGlobal('fetch', fetch);
  render(open('recover'));
  const link = screen.getByRole('link');
  fireEvent.focus(link);
  await screen.findByText('No preview available');
  fireEvent.blur(link);
  fireEvent.focus(link);
  await screen.findByText('Recovered');
  fireEvent.blur(link);
  fireEvent.focus(link);
  expect(await screen.findByText('Recovered')).toBeTruthy();
  expect(fetch).toHaveBeenCalledTimes(2);
  fireEvent.scroll(document);
  expect(screen.queryByRole('tooltip')).toBeNull();
});
