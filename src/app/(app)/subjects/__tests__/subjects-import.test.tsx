// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SubjectsPage from '../page';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => '/subjects' }));
vi.mock('@/hooks/use-switch-subject', () => ({ useSwitchSubject: () => vi.fn() }));

const api = vi.hoisted(() => ({
  importSubject: vi.fn(),
}));

vi.mock('@/components/subjects/subjects-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/subjects/subjects-api')>();
  return {
    ...actual,
    fetchSubjects: vi.fn(async () => [
      { id: 's1', slug: 'math', name: 'Math', description: '', augmentationLevel: 'standard', pageCount: 2 },
    ]),
    importSubject: api.importSubject,
  };
});

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SubjectsPage />
    </QueryClientProvider>,
  );
}

function upload(container: HTMLElement, name: string) {
  const input = container.querySelector('input[type=file]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File(['zip'], name)] } });
}

beforeEach(() => {
  api.importSubject.mockReset();
  vi.spyOn(window, 'prompt').mockImplementation(() => 'should-not-be-used');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('主题 ZIP 导入冲突', () => {
  it('冲突时打开弹窗而非 window.prompt，确认后携新 slug 重试', async () => {
    const { ImportSubjectError } = await import('@/components/subjects/subjects-api');
    api.importSubject
      .mockRejectedValueOnce(new ImportSubjectError('slug exists', 'slug-conflict'))
      .mockResolvedValueOnce({ subject: {}, stats: { pages: 1, sources: 0, assets: 0 } });
    const { container } = mount();
    await screen.findByText('Math');
    upload(container, 'math.zip');
    const dialog = await screen.findByRole('dialog', { name: 'Slug already in use' });
    expect(window.prompt).not.toHaveBeenCalled();
    const input = within(dialog).getByLabelText('Slug') as HTMLInputElement;
    expect(input.value).toBe('math-2');
    fireEvent.click(within(dialog).getByRole('button', { name: /Import with this slug/ }));
    await waitFor(() => expect(api.importSubject).toHaveBeenCalledTimes(2));
    expect(api.importSubject.mock.calls[1][1]).toBe('math-2');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('重新冲突时在弹窗内完整展示错误，非冲突错误在页面横幅展示并可关闭', async () => {
    const { ImportSubjectError } = await import('@/components/subjects/subjects-api');
    const long = 'Import failed: ' + 'archive payload rejected because '.repeat(6);
    api.importSubject
      .mockRejectedValueOnce(new ImportSubjectError('slug exists', 'slug-conflict'))
      .mockRejectedValueOnce(new ImportSubjectError(long, 'slug-conflict'));
    const { container } = mount();
    await screen.findByText('Math');
    upload(container, 'math.zip');
    const dialog = await screen.findByRole('dialog', { name: 'Slug already in use' });
    fireEvent.click(within(dialog).getByRole('button', { name: /Import with this slug/ }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain(long);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    cleanup();
    api.importSubject.mockReset();
    api.importSubject.mockRejectedValueOnce(new ImportSubjectError(long, 'invalid-archive'));
    const second = mount();
    await screen.findByText('Math');
    upload(second.container, 'broken.zip');
    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toContain(long);
    expect(banner.className).toContain('break-words');
    fireEvent.click(within(banner).getByRole('button'));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});
