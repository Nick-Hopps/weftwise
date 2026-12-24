// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/components/i18n-provider';
import { useUIStore } from '@/stores/ui-store';
import SubjectsPage from '../page';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useUIStore.setState({ currentSubjectId: null });
  useUIStore.getState().closeSubjectDialog();
});

it('主题读取失败与空列表分开，允许在原地重试', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ error: 'unavailable' }, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json([
        { id: 'a', name: '计算机网络', slug: 'network', pageCount: 23, augmentationLevel: 'standard' },
      ]),
    );
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="zh-CN">
        <SubjectsPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
  expect((await screen.findByRole('alert')).textContent).toContain('无法加载主题');
  expect(screen.queryByText('还没有主题')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(await screen.findByText('计算机网络')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('书架可按描述与 slug 搜索，列表偏好跨刷新，来源和标识取自主题', async () => {
  const client = new QueryClient();
  client.setQueryData(
    ['subjects'],
    [
      {
        id: 'a',
        name: '基础',
        slug: 'network',
        pageCount: 23,
        sourceCount: 5,
        description: '通信',
        augmentationLevel: 'deep',
        icon: 'orbit',
        color: 'blue',
      },
      {
        id: 'b',
        name: '基础',
        slug: 'ai',
        pageCount: 11,
        sourceCount: 1,
        description: '神经网络',
        augmentationLevel: 'light',
      },
    ],
  );
  const mount = () =>
    render(
      <QueryClientProvider client={client}>
        <I18nProvider initialLocale="zh-CN">
          <SubjectsPage />
        </I18nProvider>
      </QueryClientProvider>,
    );
  const view = mount();
  expect(screen.getByRole('button', { name: '书架视图' }).getAttribute('aria-pressed')).toBe('true');
  const filter = screen.getByRole('searchbox');
  fireEvent.change(filter, { target: { value: ' NETWork ' } });
  expect(
    screen
      .getByText('5 份来源')
      .closest('button')
      ?.querySelector('[data-subject-icon="orbit"][data-subject-color="blue"]'),
  ).toBeTruthy();
  expect(screen.queryByText('1 份来源')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '列表视图' }));
  fireEvent.change(filter, { target: { value: '神经' } });
  expect(screen.getByText('1 份来源')).toBeTruthy();
  fireEvent.change(filter, { target: { value: 'xyz' } });
  fireEvent.click(screen.getByRole('button', { name: '清空搜索' }));
  expect(screen.getAllByText('基础')).toHaveLength(2);
  view.unmount();
  mount();
  expect(screen.getByRole('button', { name: '列表视图' }).getAttribute('aria-pressed')).toBe('true');
});

it('新建只发一次请求，标识、名称和增强级别一起提交', async () => {
  const { createSubject } = await import('@/components/subjects/subjects-api');
  const request = vi.fn(async () => Response.json({ id: 'created' }));
  vi.stubGlobal('fetch', request);
  const payload = {
    slug: 'abc',
    name: '主题',
    color: 'blue',
    icon: 'orbit',
    description: '测试',
    augmentationLevel: 'deep',
  } as const;
  await createSubject(payload);
  expect(request).toHaveBeenCalledTimes(1);
  expect(JSON.parse((request.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual(
    payload,
  );
});

it('切换器先拿到缓存时，书架仍使用同一份骨架完成 hydration', async () => {
  const { renderToString } = await import('react-dom/server');
  const { hydrateRoot } = await import('react-dom/client');
  const { act } = await import('@testing-library/react');
  const view = (client: QueryClient) => (
    <QueryClientProvider client={client}>
      <SubjectsPage />
    </QueryClientProvider>
  );
  const el = document.createElement('div');
  el.innerHTML = renderToString(view(new QueryClient()));
  const warmed = new QueryClient();
  warmed.setQueryData(
    ['subjects'],
    [{ id: '1', name: 'Test', slug: 'test', pageCount: 2, augmentationLevel: 'standard' }],
  );
  const onRecoverableError = vi.fn();
  let root!: ReturnType<typeof hydrateRoot>;
  await act(async () => {
    root = hydrateRoot(el, view(warmed), { onRecoverableError });
  });
  expect(el.textContent).toContain('Test');
  await act(async () => root.unmount());
  expect(onRecoverableError).not.toHaveBeenCalled();
});

it('当前主题显示封面胶囊与高亮，切换后高亮跟随，列表视图把标记移到标题旁', async () => {
  localStorage.setItem('weftwise:subject-view', 'shelf');
  useUIStore.setState({ currentSubjectId: 'a' });
  const client = new QueryClient();
  client.setQueryData(
    ['subjects'],
    [
      {
        id: 'a',
        name: '网络',
        slug: 'network',
        pageCount: 3,
        sourceCount: 1,
        description: '通信',
        augmentationLevel: 'deep',
        icon: 'orbit',
        color: 'blue',
      },
      { id: 'b', name: 'AI', slug: 'ai', pageCount: 2, augmentationLevel: 'light' },
    ],
  );
  render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="zh-CN">
        <SubjectsPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
  const cardOf = (slug: string) =>
    screen.getByText(slug).closest('.subject-card') as HTMLElement;
  const network = () => cardOf('network');
  const ai = () => cardOf('ai');

  expect(network().getAttribute('data-subject-color')).toBe('blue');
  expect(network().getAttribute('data-active')).toBe('true');
  expect(network().querySelector('.subject-open')?.getAttribute('aria-current')).toBe('true');
  expect(network().querySelector('.subject-cover .subject-active-pill')?.textContent).toContain('当前');
  expect(network().querySelector('.subject-list-pill')).toBeNull();
  expect(network().querySelector('.subject-level')?.textContent).toBe('深度');
  expect(ai().getAttribute('data-active')).toBeNull();
  expect(ai().querySelector('.subject-active-pill')).toBeNull();
  expect(ai().querySelector('[aria-current="true"]')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '列表视图' }));
  expect(network().querySelector('.subject-title-row .subject-list-pill')?.textContent).toContain('当前');
  expect(network().querySelector('.subject-active-pill')).toBeNull();

  fireEvent.click(ai().querySelector('.subject-open')!);
  expect(useUIStore.getState().currentSubjectId).toBe('b');
  expect(ai().getAttribute('data-active')).toBe('true');
  expect(ai().querySelector('.subject-open')?.getAttribute('aria-current')).toBe('true');
  expect(ai().querySelector('.subject-title-row .subject-list-pill')?.textContent).toContain('当前');
  expect(network().getAttribute('data-active')).toBeNull();
  expect(network().querySelector('.subject-active-pill, .subject-list-pill')).toBeNull();
});

it('书架和列表的省略号只打开对应主题设置，缺失的来源数不补零', () => {
  useUIStore.setState({ currentSubjectId: 'a' });
  const client = new QueryClient();
  client.setQueryData(['subjects'], [
    { id: 'a', name: '网络', slug: 'network', pageCount: 3, sourceCount: 0, augmentationLevel: 'deep' },
    { id: 'b', name: '音乐', slug: 'music', pageCount: 0, augmentationLevel: 'light' },
  ]);
  render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="zh-CN">
        <SubjectsPage />
      </I18nProvider>
    </QueryClientProvider>,
  );

  for (const view of ['书架视图', '列表视图']) {
    fireEvent.click(screen.getByRole('button', { name: view }));
    expect(screen.getAllByText('0 份来源')).toHaveLength(1);
    const settings = screen.getByRole('button', { name: '音乐 的设置' });
    expect(settings.getAttribute('aria-haspopup')).toBe('dialog');
    fireEvent.click(settings);
    expect(useUIStore.getState().subjectDialog).toMatchObject({ open: true, mode: 'edit', subjectId: 'b' });
    expect(useUIStore.getState().currentSubjectId).toBe('a');
    useUIStore.getState().closeSubjectDialog();
  }
});
