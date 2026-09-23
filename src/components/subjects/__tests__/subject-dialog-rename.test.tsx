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
