// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

// 必须先于 store 模块求值（ESM import 按顺序执行）；原因见该模块注释。
import '@/test/local-storage-shim';
import { useUIStore } from '@/stores/ui-store';
import { SubjectDialog } from '@/components/subjects/subject-dialog';

const SUBJECT = {
  id: 'id-a', slug: 'a', name: '旧名', description: '', augmentationLevel: 'standard',
  createdAt: '', updatedAt: '', pageCount: 0,
};

const api = vi.hoisted(() => ({
  patchSubject: vi.fn(async (payload: Record<string, unknown>) => ({ ...payload, metaPagesSynced: true })),
}));

vi.mock('@/components/subjects/subjects-api', () => ({
  fetchSubjects: vi.fn(async () => [SUBJECT]),
  createSubject: vi.fn(),
  patchSubject: api.patchSubject,
  deleteSubject: vi.fn(),
  subjectExportUrl: () => '#',
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('@/hooks/use-current-subject', () => ({ useCurrentSubject: () => ({ id: 'id-other' }) }));
vi.mock('@/hooks/use-switch-subject', () => ({ useSwitchSubject: () => vi.fn() }));
vi.mock('@/components/i18n-provider', () => ({ useI18n: () => ({ t: (k: string) => k }) }));

describe('SubjectDialog 编辑保存', () => {
  afterEach(cleanup);

  it('保存成功后刷新页面列表缓存，导航树显示同步后的元页面标题', async () => {
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    useUIStore.getState().openSubjectDialog({ mode: 'edit', subjectId: SUBJECT.id });
    render(
      <QueryClientProvider client={queryClient}>
        <SubjectDialog />
      </QueryClientProvider>,
    );

    const nameInput = await screen.findByDisplayValue('旧名');
    fireEvent.change(nameInput, { target: { value: '新名' } });
    fireEvent.click(screen.getByText('subjects.dialog.save'));

    await waitFor(() => expect(api.patchSubject).toHaveBeenCalled());
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['pages'] }),
    );
  });
});

it('主题设置能改标识，刷新统计不会重置输入或触发改名同步', async () => {
  const client = new QueryClient();
  const entry = { ...SUBJECT, icon: 'orbit', color: 'blue' };
  client.setQueryData(['subjects'], [entry]);
  api.patchSubject.mockClear();
  useUIStore.getState().openSubjectDialog({ mode: 'edit', subjectId: SUBJECT.id });
  render(
    <QueryClientProvider client={client}>
      <SubjectDialog />
    </QueryClientProvider>,
  );
  const choice = (field: string) => screen.getByRole('button', { name: 'subjects.' + field });
  expect(choice('icon.orbit').getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(choice('icon.leaf'));
  fireEvent.click(choice('color.teal'));
  client.setQueryData(['subjects'], [{ ...entry, pageCount: 32 }]);
  await waitFor(() => expect(choice('icon.leaf').getAttribute('aria-pressed')).toBe('true'));
  fireEvent.click(screen.getByText('subjects.dialog.save'));
  await waitFor(() =>
    expect(api.patchSubject).toHaveBeenCalledWith(
      expect.objectContaining({ color: 'teal', icon: 'leaf' }),
      expect.anything(),
    ),
  );
  expect(api.patchSubject.mock.calls[0][0]).not.toHaveProperty('name');
  cleanup();
});

it('编辑弹窗为单栏结构，头部徽标随图标和颜色实时变化', async () => {
  const client = new QueryClient();
  client.setQueryData(['subjects'], [{ ...SUBJECT, icon: 'orbit', color: 'blue' }]);
  useUIStore.getState().openSubjectDialog({ mode: 'edit', subjectId: SUBJECT.id });
  render(
    <QueryClientProvider client={client}>
      <SubjectDialog />
    </QueryClientProvider>,
  );
  const nameInput = await screen.findByDisplayValue('旧名');
  const dialog = screen.getByRole('dialog');
  expect(dialog.querySelectorAll('section')).toHaveLength(4);
  expect(dialog.querySelector('.preview-card')).toBeNull();
  const badge = () => dialog.querySelector('[data-subject-icon]') as HTMLElement;
  expect(badge().getAttribute('data-subject-icon')).toBe('orbit');
  expect(badge().getAttribute('data-subject-color')).toBe('blue');
  fireEvent.click(screen.getByRole('button', { name: 'subjects.icon.leaf' }));
  fireEvent.click(screen.getByRole('button', { name: 'subjects.color.teal' }));
  expect(badge().getAttribute('data-subject-icon')).toBe('leaf');
  expect(badge().getAttribute('data-subject-color')).toBe('teal');
  expect(nameInput).toBeTruthy();
  expect(dialog.textContent).toContain('subjects.dialog.sectionManage');
  expect(screen.getByRole('button', { name: 'subjects.dialog.exportAction' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'subjects.dialog.delete' })).toBeTruthy();
  cleanup();
  useUIStore.getState().closeSubjectDialog();
});

it('新建弹窗为三段且头部徽标同样跟随外观选择', async () => {
  useUIStore.getState().openSubjectDialog({ mode: 'create' });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SubjectDialog />
    </QueryClientProvider>,
  );
  const dialog = await screen.findByRole('dialog');
  expect(dialog.querySelectorAll('section')).toHaveLength(3);
  expect(dialog.textContent).not.toContain('subjects.dialog.sectionManage');
  const badge = () => dialog.querySelector('[data-subject-icon]') as HTMLElement;
  fireEvent.click(screen.getByRole('button', { name: 'subjects.icon.music' }));
  fireEvent.click(screen.getByRole('button', { name: 'subjects.color.rose' }));
  expect(badge().getAttribute('data-subject-icon')).toBe('music');
  expect(badge().getAttribute('data-subject-color')).toBe('rose');
  cleanup();
  useUIStore.getState().closeSubjectDialog();
});
