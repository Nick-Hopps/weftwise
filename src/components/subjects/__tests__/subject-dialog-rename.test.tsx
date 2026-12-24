// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

const current = vi.hoisted(() => ({ id: 'id-other' }));
const api = vi.hoisted(() => ({
  createSubject: vi.fn(),
  SubjectSlugGenerationError: class extends Error {},
  patchSubject: vi.fn(async (payload: Record<string, unknown>) => ({ ...payload, metaPagesSynced: true })),
  deleteSubject: vi.fn(async (id: string) => ({ subjectId: id, replacement: null })),
  subjectExportUrl: vi.fn(() => '#'),
  downloadSubjectExport: vi.fn(),
}));

vi.mock('@/components/subjects/subjects-api', () => ({
  fetchSubjects: vi.fn(async () => [SUBJECT]),
  createSubject: api.createSubject,
  SubjectSlugGenerationError: api.SubjectSlugGenerationError,
  patchSubject: api.patchSubject,
  deleteSubject: api.deleteSubject,
  subjectExportUrl: api.subjectExportUrl,
  downloadSubjectExport: api.downloadSubjectExport,
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('@/hooks/use-current-subject', () => ({ useCurrentSubject: () => ({ id: current.id }) }));
vi.mock('@/hooks/use-switch-subject', () => ({ useSwitchSubject: () => vi.fn() }));
vi.mock('@/components/i18n-provider', () => ({ useI18n: () => ({ t: (k: string) => k }) }));

afterEach(() => {
  cleanup();
  current.id = 'id-other';
  api.createSubject.mockReset();
  useUIStore.getState().closeSubjectDialog();
});

describe('SubjectDialog 编辑保存', () => {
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
  await screen.findByDisplayValue('旧名');
  const dialog = screen.getByRole('dialog');
  expect(dialog.querySelectorAll('section')).toHaveLength(4);
  expect(dialog.querySelectorAll('[data-subject-icon]')).toHaveLength(1);
  const headerBadge = () => dialog.querySelector('[data-dialog-header] [data-subject-icon]') as HTMLElement;
  expect(headerBadge().getAttribute('data-subject-icon')).toBe('orbit');
  expect(headerBadge().getAttribute('data-subject-color')).toBe('blue');
  fireEvent.click(screen.getByRole('button', { name: 'subjects.icon.leaf' }));
  fireEvent.click(screen.getByRole('button', { name: 'subjects.color.teal' }));
  expect(headerBadge().getAttribute('data-subject-icon')).toBe('leaf');
  expect(headerBadge().getAttribute('data-subject-color')).toBe('teal');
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
  expect(dialog.querySelectorAll('[data-subject-icon]')).toHaveLength(1);
  const headerBadge = () => dialog.querySelector('[data-dialog-header] [data-subject-icon]') as HTMLElement;
  fireEvent.click(screen.getByRole('button', { name: 'subjects.icon.music' }));
  fireEvent.click(screen.getByRole('button', { name: 'subjects.color.rose' }));
  expect(headerBadge().getAttribute('data-subject-icon')).toBe('music');
  expect(headerBadge().getAttribute('data-subject-color')).toBe('rose');
  cleanup();
  useUIStore.getState().closeSubjectDialog();
});

it('删除需二次确认，首次点击只展开警告，确认后才提交删除', async () => {
  const client = new QueryClient();
  client.setQueryData(['subjects'], [SUBJECT]);
  api.deleteSubject.mockClear();
  useUIStore.getState().openSubjectDialog({ mode: 'edit', subjectId: SUBJECT.id });
  render(
    <QueryClientProvider client={client}>
      <SubjectDialog />
    </QueryClientProvider>,
  );
  await screen.findByDisplayValue('旧名');
  fireEvent.click(screen.getByRole('button', { name: 'subjects.dialog.delete' }));
  expect(screen.getByRole('button', { name: 'subjects.dialog.confirmDelete' })).toBeTruthy();
  expect(screen.getByText('subjects.dialog.deleteWarning')).toBeTruthy();
  expect(api.deleteSubject).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'subjects.dialog.confirmDelete' }));
  await waitFor(() => expect(api.deleteSubject).toHaveBeenCalled());
  expect(api.deleteSubject.mock.calls[0]?.[0]).toBe(SUBJECT.id);
  cleanup();
  useUIStore.getState().closeSubjectDialog();
});

it('导出管理行按主题 ID 触发下载', async () => {
  const client = new QueryClient();
  client.setQueryData(['subjects'], [SUBJECT]);
  api.downloadSubjectExport.mockClear();
  useUIStore.getState().openSubjectDialog({ mode: 'edit', subjectId: SUBJECT.id });
  render(
    <QueryClientProvider client={client}>
      <SubjectDialog />
    </QueryClientProvider>,
  );
  await screen.findByDisplayValue('旧名');
  fireEvent.click(screen.getByRole('button', { name: 'subjects.dialog.exportAction' }));
  expect(api.downloadSubjectExport).toHaveBeenCalledWith(SUBJECT.id);
});

it('新建时只在提交后请求自动生成，失败保留草稿并支持手填', async () => {
  api.createSubject.mockRejectedValueOnce(new api.SubjectSlugGenerationError()).mockResolvedValueOnce(SUBJECT);
  useUIStore.getState().openSubjectDialog({ mode: 'create' });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SubjectDialog />
    </QueryClientProvider>,
  );
  const name = screen.getByPlaceholderText('subjects.dialog.namePlaceholder');
  fireEvent.change(name, { target: { value: '机器学习' } });
  expect(api.createSubject).not.toHaveBeenCalled();
  const submit = () => fireEvent.click(screen.getByRole('button', { name: 'subjects.dialog.create' }));
  submit();
  expect((await screen.findByRole('alert')).textContent).toContain('subjects.dialog.slugError');
  expect(api.createSubject.mock.calls[0][0]).toMatchObject({ name: '机器学习', description: '' });
  expect(api.createSubject.mock.calls[0][0]).not.toHaveProperty('slug');
  expect(screen.getByDisplayValue('机器学习')).toBe(name);
  fireEvent.change(screen.getByRole('textbox', { name: 'subjects.dialog.slug' }), {
    target: { value: 'ML-Notes-' },
  });
  submit();
  await waitFor(() => expect(api.createSubject).toHaveBeenCalledTimes(2));
  expect(api.createSubject.mock.calls[1][0]).toMatchObject({ name: '机器学习', slug: 'ml-notes' });
});

it('自定义 slug 清空后可直接重试自动生成，保持描述', async () => {
  api.createSubject.mockRejectedValueOnce(new api.SubjectSlugGenerationError()).mockResolvedValueOnce(SUBJECT);
  useUIStore.getState().openSubjectDialog({ mode: 'create' });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SubjectDialog />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByPlaceholderText('subjects.dialog.namePlaceholder'), {
    target: { value: 'Rust 学习' },
  });
  fireEvent.change(screen.getByLabelText('subjects.dialog.description'), { target: { value: '备注' } });
  fireEvent.click(screen.getByRole('button', { name: 'subjects.dialog.customizeSlug' }));
  const slug = screen.getByRole('textbox', { name: 'subjects.dialog.slug' });
  fireEvent.change(slug, { target: { value: 'rust-notes' } });
  expect(screen.getByDisplayValue('rust-notes')).toBe(slug);
  fireEvent.change(slug, { target: { value: '' } });
  const submit = () => fireEvent.click(screen.getByRole('button', { name: 'subjects.dialog.create' }));
  submit();
  await screen.findByRole('alert');
  submit();
  await waitFor(() => expect(api.createSubject).toHaveBeenCalledTimes(2));
  for (const [payload] of api.createSubject.mock.calls) {
    expect(payload).not.toHaveProperty('slug');
    expect(payload.description).toBe('备注');
  }
});

it.each([true, false])('自动描述回填不覆盖其他草稿或手填描述，已手填=%s', async (typed) => {
  const client = new QueryClient();
  client.setQueryData(['subjects'], [SUBJECT]);
  useUIStore.getState().openSubjectDialog({ mode: 'edit', subjectId: SUBJECT.id });
  render(
    <QueryClientProvider client={client}>
      <SubjectDialog />
    </QueryClientProvider>,
  );
  fireEvent.change(await screen.findByDisplayValue('旧名'), { target: { value: '草稿' } });
  if (typed) fireEvent.change(screen.getByLabelText('subjects.dialog.description'), { target: { value: '手填' } });
  client.setQueryData(['subjects'], [{ ...SUBJECT, description: '自动生成', sourceCount: 1 }]);
  await screen.findByText('subjects.sources');
  expect(screen.getByDisplayValue(typed ? '手填' : '自动生成')).toBeTruthy();
  expect(screen.getByDisplayValue('草稿')).toBeTruthy();
  api.patchSubject.mockClear();
  fireEvent.click(screen.getByText('subjects.dialog.save'));
  await waitFor(() => expect(api.patchSubject).toHaveBeenCalledTimes(1));
  expect(api.patchSubject.mock.calls[0][0]).toEqual({ id: SUBJECT.id, name: '草稿', ...(typed && { description: '手填' }) });
});

it('编辑当前主题时头部显示当前标记，编辑其他主题不显示', async () => {
  const client = new QueryClient();
  client.setQueryData(['subjects'], [SUBJECT]);
  current.id = SUBJECT.id;
  useUIStore.getState().openSubjectDialog({ mode: 'edit', subjectId: SUBJECT.id });
  render(
    <QueryClientProvider client={client}>
      <SubjectDialog />
    </QueryClientProvider>,
  );
  const dialog = await screen.findByRole('dialog');
  await screen.findByDisplayValue('旧名');
  expect(dialog.querySelector('[data-dialog-header]')?.textContent).toContain('subjects.active');
  cleanup();
  current.id = 'id-other';
  useUIStore.getState().openSubjectDialog({ mode: 'edit', subjectId: SUBJECT.id });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SubjectDialog />
    </QueryClientProvider>,
  );
  await screen.findByDisplayValue('旧名');
  expect(screen.getByRole('dialog').querySelector('[data-dialog-header]')?.textContent).not.toContain('subjects.active');
});

it('编辑头部保留已保存的名称，统计刷新和外观预览互不覆盖', async () => {
  const client = new QueryClient();
  client.setQueryData(['subjects'], [SUBJECT]);
  useUIStore.getState().openSubjectDialog({ mode: 'edit', subjectId: SUBJECT.id });
  render(
    <QueryClientProvider client={client}>
      <SubjectDialog />
    </QueryClientProvider>,
  );
  const input = await screen.findByDisplayValue('旧名');
  const header = screen.getByRole('dialog').querySelector('[data-dialog-header]')!;
  expect(header.querySelector('h2')?.textContent).toContain('旧名');
  expect(header.textContent).toContain('subjects.pages');
  expect(header.textContent).not.toContain('subjects.sources');
  fireEvent.change(input, { target: { value: '未保存的新名' } });
  fireEvent.click(screen.getByRole('button', { name: 'subjects.color.teal' }));
  client.setQueryData(['subjects'], [{ ...SUBJECT, sourceCount: 0 }]);
  await waitFor(() => expect(header.textContent).toContain('subjects.sources'));
  expect(header.getAttribute('data-subject-color')).toBe('teal');
  expect(header.querySelector('h2')?.textContent).toContain('旧名');
  expect(screen.getByDisplayValue('未保存的新名')).toBe(input);
});

it.each([false, true])('提交期间锁定创建内容且失败后恢复，已展开自定义=%s', async (custom) => {
  let fail!: (error: Error) => void;
  api.createSubject.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
  useUIStore.getState().openSubjectDialog({ mode: 'create' });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SubjectDialog />
    </QueryClientProvider>,
  );
  const name = screen.getByPlaceholderText('subjects.dialog.namePlaceholder');
  const description = screen.getByLabelText('subjects.dialog.description');
  const customize = screen.getByRole('button', { name: 'subjects.dialog.customizeSlug' });
  fireEvent.change(name, { target: { value: '机器学习' } });
  fireEvent.change(description, { target: { value: '基础概念' } });
  if (custom) fireEvent.click(customize);
  const slugControl = custom ? screen.getByRole('textbox', { name: 'subjects.dialog.slug' }) : customize;
  const submit = screen.getByRole('button', { name: 'subjects.dialog.create' });
  fireEvent.click(submit);
  await screen.findByRole('button', { name: 'subjects.dialog.generatingSlug' });
  for (const control of [name, description, slugControl, submit]) {
    expect(control.matches(':disabled')).toBe(true);
  }
  expect(screen.getByRole('button', { name: 'subjects.dialog.close' }).matches(':disabled')).toBe(false);
  expect(screen.getByRole('button', { name: 'common.cancel' }).matches(':disabled')).toBe(false);
  fail(new api.SubjectSlugGenerationError());
  await screen.findByRole('alert');
  for (const control of [name, description, screen.getByRole('textbox', { name: 'subjects.dialog.slug' }), submit]) {
    expect(control.matches(':disabled')).toBe(false);
  }
  expect(screen.getByDisplayValue('机器学习')).toBe(name);
  expect(screen.getByDisplayValue('基础概念')).toBe(description);
});

it('同一轮渲染前连续提交也只请求创建一次', async () => {
  api.createSubject.mockReturnValue(new Promise(() => {}));
  useUIStore.getState().openSubjectDialog({ mode: 'create' });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SubjectDialog />
    </QueryClientProvider>,
  );
  const name = screen.getByPlaceholderText('subjects.dialog.namePlaceholder');
  fireEvent.change(name, { target: { value: '机器学习' } });
  const form = name.closest('form')!;
  act(() => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  await screen.findByRole('button', { name: 'subjects.dialog.generatingSlug' });
  expect(api.createSubject).toHaveBeenCalledTimes(1);
});

it('其他窗口更新后保留已改字段，未改字段跟随刷新且不随保存回写', async () => {
  const client = new QueryClient();
  const initial = { ...SUBJECT, color: 'blue', icon: 'book' };
  client.setQueryData(['subjects'], [initial]);
  useUIStore.getState().openSubjectDialog({ mode: 'edit', subjectId: SUBJECT.id });
  render(
    <QueryClientProvider client={client}>
      <SubjectDialog />
    </QueryClientProvider>,
  );
  fireEvent.change(await screen.findByDisplayValue('旧名'), { target: { value: '草稿名称' } });
  fireEvent.click(screen.getByRole('button', { name: 'subjects.icon.leaf' }));
  fireEvent.click(screen.getByRole('radio', { name: /augmentation.deep.label/ }));
  client.setQueryData(['subjects'], [{ ...initial, color: 'teal', description: '后台描述' }]);
  await screen.findByDisplayValue('后台描述');
  const badge = () => screen.getByRole('dialog').querySelector('[data-dialog-header] [data-subject-icon]');
  await waitFor(() => expect(badge()?.getAttribute('data-subject-color')).toBe('teal'));
  expect(badge()?.getAttribute('data-subject-icon')).toBe('leaf');
  expect(screen.getByDisplayValue('草稿名称')).toBeTruthy();
  api.patchSubject.mockClear();
  fireEvent.click(screen.getByText('subjects.dialog.save'));
  await waitFor(() => expect(api.patchSubject).toHaveBeenCalledTimes(1));
  expect(api.patchSubject.mock.calls[0][0]).toEqual({
    id: initial.id, name: '草稿名称', icon: 'leaf', augmentationLevel: 'deep',
  });
});

it('改回原值后继续接收其他窗口更新，保存名称时不回写旧值', async () => {
  const client = new QueryClient();
  const initial = { ...SUBJECT, icon: 'book', color: 'blue' };
  client.setQueryData(['subjects'], [initial]);
  useUIStore.getState().openSubjectDialog({ mode: 'edit', subjectId: SUBJECT.id });
  render(
    <QueryClientProvider client={client}>
      <SubjectDialog />
    </QueryClientProvider>,
  );
  fireEvent.change(await screen.findByDisplayValue('旧名'), { target: { value: '新名' } });
  const choose = (key: string) => fireEvent.click(screen.getByRole('button', { name: 'subjects.' + key }));
  choose('color.teal');
  choose('color.blue');
  choose('icon.leaf');
  choose('icon.book');
  const description = screen.getByLabelText('subjects.dialog.description');
  fireEvent.change(description, { target: { value: '临时输入' } });
  fireEvent.change(description, { target: { value: '' } });
  fireEvent.click(screen.getByRole('radio', { name: /augmentation.deep.label/ }));
  fireEvent.click(screen.getByRole('radio', { name: /augmentation.standard.label/ }));
  client.setQueryData(['subjects'], [{
    ...initial, description: '新简介', color: 'rose', icon: 'music', augmentationLevel: 'light', sourceCount: 2,
  }]);
  await screen.findByText('subjects.sources');
  expect(screen.getByRole('button', { name: 'subjects.color.rose' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('button', { name: 'subjects.icon.music' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByDisplayValue('新简介')).toBe(description);
  expect(screen.getByRole('radio', { name: /augmentation.light.label/ }).getAttribute('aria-checked')).toBe('true');
  api.patchSubject.mockClear();
  fireEvent.click(screen.getByText('subjects.dialog.save'));
  await waitFor(() => expect(api.patchSubject).toHaveBeenCalledTimes(1));
  expect(api.patchSubject.mock.calls[0][0]).toEqual({ id: initial.id, name: '新名' });
});
