// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useUIStore } from '@/stores/ui-store';
import { SettingsDialog } from '../settings-dialog';
import { I18nProvider } from '@/components/i18n-provider';
import { APP_VERSION } from '../settings-categories';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
let client: QueryClient;
let data: Record<string, unknown>;
let writes: Record<string, unknown>[];
let profile: string;
const request = vi.fn<typeof fetch>();
const discover = vi.fn<() => Promise<Response>>();
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useUIStore.setState({ ...useUIStore.getInitialState(), currentSubjectId: 'a', settingsDialogOpen: true });
  writes = [];
  profile = 'Engineering';
  const teachingStarts = [
    { subjectId: 'b', name: 'Biology', slug: 'biology', startingPoint: 'Cells' },
    { subjectId: 'a', name: 'Algebra', slug: 'algebra', startingPoint: '' },
  ];
  data = {
    readingFont: 'serif',
    bodyFontSize: 18,
    readingLineHeight: 1.9,
    readingWidth: 740,
    wikiLanguage: 'Chinese',
    agentMaxSteps: 25,
    agentMaxParallelSubAgents: 3,
    agentTaskRouterMode: 'frontmatter-override',
    agentMaxTokensPerJob: 1200000,
    agentAutoCurate: true,
    ingestConcurrency: 2,
    webSearchProvider: 'tavily',
    webSearchAccountRevisions: { deepseek: 'ds', zhipu: 'glm' },
    webSearchConfigured: true,
    webSearchMaxResults: 5,
  };
  client.setQueryData(['app-settings'], data);
  discover.mockReset().mockImplementation(async () => Response.json({ installed: [] }));
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (url === '/api/settings/models' && init?.body && JSON.parse(String(init.body)).action === 'discover') {
      expect(init.method).toBe('POST');
      return discover();
    }
    return request(url, init);
  });
  request.mockReset().mockImplementation(async (url, init) => {
    if (url === '/api/settings/models') return Response.json({
      profiles: [{ id: 'profile', provider: 'google', models: ['gemini'] }],
      routes: ['defaults', 'query'].map(task => ({ task, model: 'gemini', profile: 'profile', source: 'default' })),
      exists: true, revision: 'rev',
    });
    if (init?.method === 'PUT') {
      const patch = JSON.parse(String(init.body));
      writes.push(patch);
      for (const change of patch.teachingStarts ?? []) {
        teachingStarts.find(row => row.subjectId === change.subjectId)!.startingPoint = change.startingPoint.trim();
      }
      if ('backgroundSummary' in patch) profile = patch.backgroundSummary;
      else data = { ...data, ...patch };
    }
    if (String(url).startsWith('/api/profile'))
      return Response.json({ profile: { backgroundSummary: profile }, teachingStarts });
    if (String(url).startsWith('/api/usage')) return Response.json({ rows: [] });
    if (String(url).startsWith('/api/subjects')) return Response.json([]);
    if (String(url) === '/api/settings?view=workspace') return Response.json(data);
    throw Error('Unexpected call ' + url);
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-reading-font');
  document.documentElement.removeAttribute('data-reduce-motion');
  document.documentElement.classList.remove('dark');
});

function mount(locale: 'en' | 'zh-CN' = 'en') {
  render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale}>
        <SettingsDialog />
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const change = (field: Element, value: string) => fireEvent.change(field, { target: { value } });
const range = (name: string) => screen.getByRole('slider', { name }) as HTMLInputElement;
const search = () => screen.getByRole('searchbox', { name: 'Search settings' });
const put = () => request.mock.calls.filter(([, init]) => init?.method === 'PUT');

it('通用只有语言、布局与快捷键。分类按功能关键词过滤、无结果可恢复并能键盘切换', () => {
  mount();
  const nav = screen.getByRole('navigation', { name: 'Settings categories' });
  expect(within(nav).getAllByRole('button')).toHaveLength(7);
  expect(screen.getByText('Interface language')).toBeTruthy();
  expect(screen.getByText('Wiki language')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Reset layout' })).toBeTruthy();
  expect(screen.queryByText('Body font size')).toBeNull();
  expect(document.activeElement).toBe(search());
  change(search(), '  LINE Height  ');
  expect(range('Line height').value).toBe('1.9');
  expect(range('Body font size').min).toBe('14');
  expect(range('Body font size').max).toBe('22');
  expect(screen.getByText('Reading font')).toBeTruthy();
  expect(screen.getByRole('radio', { name: 'Serif' })).toBeTruthy();
  expect(screen.getByRole('radio', { name: 'Sans serif' })).toBeTruthy();
  change(search(), 'TAVILY');
  expect(screen.getByRole('heading', { name: 'Web search' })).toBeTruthy();
  change(search(), 'zzmissing');
  expect(screen.getByText('No matching settings')).toBeTruthy();
  change(search(), '');
  const general = screen.getByRole('button', { name: 'General' });
  fireEvent.keyDown(general, { key: 'End' });
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'About' }));
  expect(screen.getByText('v' + APP_VERSION)).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: 'Home' });
  click('View shortcuts');
  expect(useUIStore.getState().shortcutsDialogOpen).toBe(true);
  expect(writes).toEqual([]);
});

it('窄屏打开设置先聚焦关闭按钮，点搜索时才需要软件键盘', () => {
  vi.stubGlobal('innerWidth', 390);
  mount();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close settings' }));
  search().focus();
  expect(document.activeElement).toBe(search());
});

it('手机跨分类的保存错误跟随当前表单滚动，重试不丢个性化草稿', async () => {
  vi.stubGlobal('innerWidth', 390);
  mount();
  request.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  change(screen.getByRole('combobox', { name: 'Wiki language' }), 'Japanese');
  await screen.findByRole('alert');
  click('Personalization');
  const bio = await screen.findByDisplayValue('Engineering');
  change(bio, 'Keep this draft');
  const panel = bio.closest('.settings-panel');
  expect(panel).toBeTruthy();
  expect(screen.getByRole('alert').closest('.settings-panel')).toBe(panel);
  click('Retry');
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(writes).toEqual([{ wikiLanguage: 'Japanese' }]);
  expect(screen.getByDisplayValue('Keep this draft')).toBe(bio);
});

it('中文按控件名也能检索，关闭后恢复默认分类和空搜索', () => {
  mount('zh-CN');
  const field = screen.getByRole('searchbox', { name: '搜索设置' });
  change(field, '霞鹜文楷');
  expect(screen.getByRole('radio', { name: '霞鹜文楷' })).toBeTruthy();
  change(field, '字号');
  expect(screen.getByRole('slider', { name: '正文字号' })).toBeTruthy();
  change(field, '并发');
  expect(screen.getByRole('spinbutton', { name: '采集并发数' })).toBeTruthy();
  click('关闭设置');
  act(() => useUIStore.getState().openSettingsDialog());
  expect((screen.getByRole('searchbox', { name: '搜索设置' }) as HTMLInputElement).value).toBe('');
  expect(screen.getByRole('heading', { name: '通用' })).toBeTruthy();
  expect(writes).toHaveLength(0);
});

it('搜索霞鹜文楷后即时预览，自动保存后应用到正文', async () => {
  mount();
  change(search(), 'LXGW WenKai');
  fireEvent.click(screen.getByRole('radio', { name: 'LXGW WenKai' }));
  expect(screen.getByLabelText('Reading preview').dataset.readingFont).toBe('wenkai');
  expect(put()).toHaveLength(0);
  await waitFor(() => expect(document.documentElement.dataset.readingFont).toBe('wenkai'));
  expect(writes).toEqual([{ readingFont: 'wenkai' }]);
});

it('阅读预览随拖动立即改变，合并快速调整，关闭也会提交最后一次偏好', async () => {
  mount();
  click('Appearance & reading');
  const preview = screen.getByLabelText('Reading preview');
  change(range('Body font size'), '19');
  change(range('Body font size'), '20');
  change(range('Line height'), '1.7');
  change(range('Text width'), '640');
  fireEvent.click(screen.getByRole('radio', { name: 'Sans serif' }));
  expect(preview.dataset.readingFont).toBe('sans');
  expect(preview.style.getPropertyValue('--wiki-line-height')).toBe('1.7');
  expect(preview.style.getPropertyValue('--wiki-body-font-size')).toBe('20px');
  expect(preview.style.getPropertyValue('--wiki-reading-width')).toBe('640px');
  expect(put()).toHaveLength(0);
  click('Close settings');
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    bodyFontSize: 20,
    readingLineHeight: 1.7,
    readingWidth: 640,
    readingFont: 'sans',
  });
  await waitFor(() =>
    expect(document.documentElement.style.getPropertyValue('--wiki-reading-width')).toBe('640px'),
  );
});

it('较慢的保存不覆盖后改的值，撤回到最初数值仍然保存', async () => {
  mount();
  click('Appearance & reading');
  let resolve!: (response: Response) => void;
  request.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  change(range('Text width'), '820');
  await waitFor(() => expect(put()).toHaveLength(1));
  change(range('Text width'), '740');
  change(range('Body font size'), '17');
  await act(async () => resolve(Response.json({ ...data, readingWidth: 820 })));
  expect(range('Text width').value).toBe('740');
  await waitFor(() => expect(put()).toHaveLength(2));
  expect(writes[0]).toEqual({ readingWidth: 740, bodyFontSize: 17 });
  await waitFor(() =>
    expect(document.documentElement.style.getPropertyValue('--wiki-reading-width')).toBe('740px'),
  );
});

it('保存失败显式保留阅读预览，重试使用同一数值；明暗和动效不写服务端', async () => {
  mount();
  click('Appearance & reading');
  fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
  fireEvent.click(screen.getByRole('switch', { name: 'Reduce motion' }));
  expect(useUIStore.getState()).toMatchObject({ themeMode: 'dark', reduceMotion: true });
  request.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  change(range('Line height'), '2.2');
  await screen.findByRole('alert');
  expect(range('Line height').value).toBe('2.2');
  expect(put()).toHaveLength(1);
  click('Retry');
  await waitFor(() => expect(writes).toEqual([{ readingLineHeight: 2.2 }]));
});

it('自动化和联网配置显式保存，校验失败不写；跨分类、搜索不丢输入，关闭前确认', async () => {
  mount();
  click('AI & models');
  fireEvent.click(screen.getByRole('tab', { name: 'Automation' }));
  const steps = screen.getByRole('spinbutton', { name: 'Max steps per agent' });
  change(steps, '0');
  fireEvent.blur(steps);
  expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
  change(steps, '33');
  fireEvent.click(screen.getByRole('switch', { name: 'Auto-curate after ingest' }));
  click('Web search');
  const limit = screen.getByRole('spinbutton');
  change(limit, '8');
  fireEvent.blur(limit);
  expect((screen.getByPlaceholderText('Configured · Leave blank to keep') as HTMLInputElement).value).toBe('');
  change(search(), 'zzmissing');
  change(search(), '');
  click('AI & models');
  fireEvent.click(screen.getByRole('tab', { name: 'Automation' }));
  expect((screen.getByRole('spinbutton', { name: 'Max steps per agent' }) as HTMLInputElement).value).toBe(
    '33',
  );
  expect(put()).toHaveLength(0);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  click('Close settings');
  expect(confirm).toHaveBeenCalledOnce();
  expect(screen.getByRole('dialog')).toBeTruthy();
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{ agentMaxSteps: 33, agentAutoCurate: false }]));
  click('Web search');
  click('Save changes');
  await waitFor(() => expect(writes[1]).toEqual({ webSearchMaxResults: 8 }));
});

it('读者背景的未保存变更不因失焦写入，保存失败后仍可重试', async () => {
  mount();
  click('Personalization');
  const bio = await screen.findByDisplayValue('Engineering');
  change(bio, 'My new goal');
  fireEvent.blur(bio);
  expect(put()).toHaveLength(0);
  request.mockResolvedValueOnce(Response.json({}, { status: 500 }));
  click('Save changes');
  await screen.findByRole('alert');
  expect(screen.getByDisplayValue('My new goal')).toBeTruthy();
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{ backgroundSummary: 'My new goal' }]));
});

it('读取失败可恢复，禁止用默认配置覆盖服务端。用量失败不显示零用量', async () => {
  client.removeQueries({ queryKey: ['app-settings'] });
  request.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  mount();
  await screen.findByRole('alert');
  click('Retry');
  await waitFor(() =>
    expect((screen.getByLabelText('Wiki language') as HTMLSelectElement).value).toBe('Chinese'),
  );
  client.setQueryData(['subjects'], []);
  request.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  click('Usage');
  await screen.findByRole('alert');
  click('Retry');
  await screen.findByText('No usage recorded yet.');
});

it('用量默认展示趋势与按 Token 排序的任务，图表和表格共享筛选与查询结果', async () => {
  client.setQueryData(['subjects'], [{ id: 's1', name: 'Notes' }]);
  const small = { task: 'alpha', model: 'm1', calls: 3, inputTokens: 10, outputTokens: 5 };
  const large = { task: 'beta', model: 'm2', calls: 1, inputTokens: 40, outputTokens: 20 };
  const report = {
    rows: [small, large],
    trend: [{ period: '2026-12-22', ...small }, { period: '2026-12-23', ...large }],
  };
  const today = { rows: [large], trend: [{ period: '00:00', ...large }] };
  request.mockResolvedValueOnce(Response.json(report))
    .mockResolvedValueOnce(Response.json(today))
    .mockResolvedValueOnce(Response.json(today));
  mount();
  click('Usage');
  const slider = await screen.findByRole('slider', { name: 'Daily tokens' });
  expect(slider.getAttribute('aria-valuetext')).toContain('2026-12-23');
  fireEvent.keyDown(slider, { key: 'Home' });
  expect(slider.getAttribute('aria-valuetext')).toBe('2026-12-22 · Calls 3 · Input 10 · Output 5');
  const chart = within(screen.getByRole('tabpanel', { name: 'Chart' }));
  expect(chart.getAllByRole('definition').map((node) => node.textContent)).toEqual(['4', '50', '25']);
  const bars = chart.getAllByRole('img');
  expect(bars[0].getAttribute('aria-label')).toContain('beta · m2');
  const input = bars[1].firstElementChild as HTMLElement;
  expect(parseFloat(input.style.width)).toBeCloseTo(100 * small.inputTokens / (large.inputTokens + large.outputTokens));
  fireEvent.click(screen.getByRole('tab', { name: 'Table' }));
  const table = within(screen.getByRole('table'));
  expect(table.getAllByRole('row')[1].textContent).toContain('alpha');
  const total = within(table.getAllByRole('row').at(-1)!);
  expect(total.getAllByRole('cell').map((node) => node.textContent)).toEqual(['Total', '', '4', '50', '25']);
  fireEvent.click(screen.getByRole('radio', { name: 'Today' }));
  await waitFor(() => expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(3));
  change(screen.getByRole('combobox', { name: 'Project' }), 's1');
  await screen.findByRole('table');
  fireEvent.keyDown(screen.getByRole('tab', { name: 'Table' }), { key: 'ArrowLeft' });
  expect(screen.getByRole('slider', { name: 'Hourly tokens' }).getAttribute('aria-valuetext')).toContain('00:00');
  expect(screen.getByRole('radio', { name: 'Today' }).getAttribute('aria-checked')).toBe('true');
  expect((screen.getByRole('combobox', { name: 'Project' }) as HTMLSelectElement).value).toBe('s1');
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    '/api/usage?window=30d',
    '/api/usage?window=today',
    '/api/usage?window=today&subjectId=s1',
  ]);
});

it('调用的 Token 为零仍展示调用次数，单时段无需除以零', async () => {
  client.setQueryData(['subjects'], []);
  const zero = { calls: 2, inputTokens: 0, outputTokens: 0 };
  request.mockResolvedValueOnce(Response.json({
    rows: [{ task: 'query', model: 'm', ...zero }],
    trend: [{ period: '2026-12-23', ...zero }],
  }));
  mount('zh-CN');
  click('用量统计');
  const slider = await screen.findByRole('slider', { name: '每日 Token 用量' });
  expect(slider.getAttribute('aria-valuetext')).toContain('调用 2 次');
  expect(screen.getByRole('img', { name: /query · m/ }).firstElementChild?.getAttribute('style')).toBe('width: 0%;');
  expect(slider.innerHTML).not.toMatch(/NaN|Infinity/);
});

it('统一使用工作台视图，界面仅拿到联网配置状态，清除之前不提交', async () => {
  client.removeQueries({ queryKey: ['app-settings'] });
  const path = '/api/settings?view=workspace';
  request.mockResolvedValueOnce(Response.json(data));
  mount();
  click('Web search');
  const reset = await screen.findByRole('checkbox');
  expect(request.mock.calls[0][0]).toBe(path);
  fireEvent.click(reset);
  expect(put()).toHaveLength(0);
  request.mockResolvedValueOnce(Response.json({ ...data, webSearchConfigured: false }));
  click('Save changes');
  await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull());
  expect(put()[0][0]).toBe(path);
  expect(JSON.parse(String(put()[0][1]?.body))).toEqual({ webSearchProvider: 'tavily', webSearchApiKey: '' });
});

it('关闭或切到其他分类后保存失败仍然可见，重试不丢原值，能放弃未保存的排版', async () => {
  mount();
  click('Appearance & reading');
  request.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  change(range('Text width'), '820');
  click('Close settings');
  expect((await screen.findByRole('alert')).textContent).toMatch(/could not be saved/);
  click('Retry');
  await waitFor(() => expect(writes).toEqual([{ readingWidth: 820 }]));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  act(() => useUIStore.getState().openSettingsDialog());
  click('Appearance & reading');
  request.mockResolvedValueOnce(Response.json({}, { status: 503 }));
  change(range('Text width'), '620');
  click('General');
  await screen.findByRole('alert');
  click('Revert changes');
  click('Appearance & reading');
  expect(range('Text width').value).toBe('820');
});

it('内容语言立即显示选择，切换分类或搜索后保存状态与失败仍可找回，重试只写该字段', async () => {
  mount();
  const language = () => screen.getByRole('combobox', { name: 'Wiki language' }) as HTMLSelectElement;
  let finish!: (value: Response) => void;
  request.mockReturnValueOnce(
    new Promise((done) => {
      finish = done;
    }),
  );
  change(language(), 'Japanese');
  await waitFor(() => expect(put()).toHaveLength(1));
  expect(language().value).toBe('Japanese');
  expect(screen.getByText('Saving…')).toBeTruthy();
  click('About');
  change(search(), 'zzmissing');
  change(search(), '');
  click('General');
  expect(language().disabled).toBe(true);
  expect(language().value).toBe('Japanese');
  click('Appearance & reading');
  await act(async () => finish(Response.json({}, { status: 503 })));
  const alert = await screen.findByRole('alert', { name: 'Wiki language' });
  expect(alert.textContent).toContain('日本語');
  click('General');
  expect(language().value).toBe('Japanese');
  expect(language().disabled).toBe(false);
  click('Retry');
  await waitFor(() => expect(writes).toEqual([{ wikiLanguage: 'Japanese' }]));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(put()).toHaveLength(2);
  expect(language().value).toBe('Japanese');
});

it('关窗后才收到内容语言写入失败时可撤回，重开仍以已保存语言为准', async () => {
  mount();
  let fail!: (value: Response) => void;
  request.mockReturnValueOnce(
    new Promise((done) => {
      fail = done;
    }),
  );
  change(screen.getByLabelText('Wiki language'), 'French');
  await waitFor(() => expect(put()).toHaveLength(1));
  click('Close settings');
  await act(async () => fail(Response.json({}, { status: 503 })));
  const alert = await screen.findByRole('alert', { name: 'Wiki language' });
  expect(alert.textContent).toContain('Français');
  fireEvent.click(within(alert).getByRole('button', { name: 'Revert changes' }));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  act(() => useUIStore.getState().openSettingsDialog());
  expect((screen.getByLabelText('Wiki language') as HTMLSelectElement).value).toBe('Chinese');
  expect(put()).toHaveLength(1);
});

it('打开设置即自动探测，切换不重复。重开后旧请求即使迟到也不能恢复本地订阅', async () => {
  let complete!: (response: Response) => void;
  discover.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  mount();
  expect(discover).toHaveBeenCalledOnce();
  click('AI & models');
  fireEvent.click(screen.getByRole('tab', { name: 'Connections' }));
  expect(screen.queryByRole('tab', { name: 'Local plans' })).toBeNull();
  click('General');
  expect(discover).toHaveBeenCalledOnce();
  click('Close settings');
  act(() => useUIStore.getState().openSettingsDialog());
  expect(discover).toHaveBeenCalledTimes(2);
  click('AI & models');
  fireEvent.click(screen.getByRole('tab', { name: 'Connections' }));
  await screen.findByText(/No supported CLI/);
  await act(async () => { complete(Response.json({ installed: ['codex'] })); });
  expect(screen.queryByRole('tab', { name: 'Local plans' })).toBeNull();
  expect(discover).toHaveBeenCalledTimes(2);
});

it('模型和自动化的草稿独立，自动化保存后模型草稿仍受保护', async () => {
  mount();
  change(search(), 'automation');
  const steps = screen.getByRole('spinbutton', { name: 'Max steps per agent' });
  change(steps, '31');
  fireEvent.click(screen.getByRole('tab', { name: 'Task models' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit query' }));
  change(screen.getByLabelText('Model'), 'draft-model');
  fireEvent.click(screen.getByRole('tab', { name: 'Automation' }));
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{ agentMaxSteps: 31 }]));
  change(search(), '');
  click('General');
  click('AI & models');
  fireEvent.click(screen.getByRole('tab', { name: 'Task models' }));
  expect((screen.getByLabelText('Model') as HTMLInputElement).value).toBe('draft-model');
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  click('Close settings');
  expect(confirm).toHaveBeenCalledOnce();
});

it('自动检测完成后才展示本地订阅，重新打开后失败时隐藏，并可继续调整自动化', async () => {
  let done!: (r: Response) => void;
  discover.mockReturnValueOnce(new Promise(resolve => { done = resolve; }))
    .mockResolvedValueOnce(Response.json({ error: 'failed' }, { status: 500 }));
  mount('zh-CN');
  click('AI 与模型');
  expect(screen.queryByRole('tab', { name: '本地订阅' })).toBeNull();
  expect(screen.getByText('正在检测本机 CLI…')).toBeTruthy();
  await act(async () => { done(Response.json({ installed: ['agy'] })); });
  fireEvent.click(await screen.findByRole('tab', { name: '本地订阅' }));
  expect(screen.getByText('Antigravity CLI')).toBeTruthy();
  expect(screen.queryByText('Claude Code')).toBeNull();
  click('关闭设置');
  act(() => useUIStore.getState().openSettingsDialog());
  click('AI 与模型');
  await screen.findByText(/无法检测本机 CLI/);
  expect(screen.queryByRole('tab', { name: '本地订阅' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: '自动化' }));
  expect(screen.getAllByRole('spinbutton')).toHaveLength(4);
  expect(discover).toHaveBeenCalledTimes(2);
});

it('远程访问限制只影响模型管理，保留独立的自动化保存能力', async () => {
  discover.mockResolvedValueOnce(Response.json({ error: 'local' }, { status: 403 }));
  mount();
  request.mockResolvedValueOnce(Response.json({ error: 'local' }, { status: 403 }));
  click('AI & models');
  expect((await screen.findByRole('alert')).textContent).toMatch(/to manage models/);
  fireEvent.click(screen.getByRole('tab', { name: 'Automation' }));
  change(screen.getByRole('spinbutton', { name: 'Max steps per agent' }), '48');
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{ agentMaxSteps: 48 }]));
});

it('检测响应中含未知工具时不显示本地订阅或查询登录状态', async () => {
  discover.mockResolvedValueOnce(Response.json({ installed: ['unexpected'] }));
  mount();
  click('AI & models');
  await screen.findByText(/Could not check for CLI tools/);
  expect(screen.queryByRole('tab', { name: 'Local plans' })).toBeNull();
  expect(request.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
});

it('按场景搜索并编辑任务后切换界面语言，原草稿仍能继续编辑或取消', async () => {
  mount();
  click('AI & models');
  fireEvent.click(screen.getByRole('tab', { name: 'Task models' }));
  const filter = await screen.findByRole('searchbox', { name: /Search tasks/ });
  change(filter, 'conclusions');
  click('Edit query');
  change(screen.getByLabelText('Model'), 'keep-my-draft');
  click('General');
  fireEvent.click(screen.getByRole('radio', { name: '简体中文' }));
  click('AI 与模型');
  expect((screen.getByLabelText('模型名称') as HTMLInputElement).value).toBe('keep-my-draft');
  expect((screen.getByRole('button', { name: '保存' }) as HTMLButtonElement).disabled).toBe(false);
  click('取消');
  expect((screen.getByRole('searchbox', { name: /搜索任务/ }) as HTMLInputElement).disabled).toBe(false);
  expect(put()).toHaveLength(0);
});


it('个性化默认当前主题，切换不丢草稿，失败重试只提交改过的起点', async () => {
  mount();
  change(search(), '讲解起点');
  const select = await screen.findByLabelText('Choose subject') as HTMLSelectElement;
  const point = () => screen.getByLabelText('Teaching starting point') as HTMLTextAreaElement;
  expect(select.value).toBe('a');
  expect(point().value).toBe('');
  change(point(), 'Equations');
  change(select, 'b');
  expect(point().value).toBe('Cells');
  change(point(), '');
  change(select, 'a');
  expect(point().value).toBe('Equations');
  expect(useUIStore.getState().currentSubjectId).toBe('a');
  expect(put()).toHaveLength(0);
  request.mockResolvedValueOnce(Response.json({}, { status: 500 }));
  click('Save changes');
  await screen.findByRole('alert');
  expect(point().value).toBe('Equations');
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{ teachingStarts: [
    { subjectId: 'a', startingPoint: 'Equations' },
    { subjectId: 'b', startingPoint: '' },
  ] }]));
  await waitFor(() => expect(screen.queryByText('Revert changes')).toBeNull());
  expect(point().value).toBe('Equations');
  change(select, 'b');
  expect(point().value).toBe('');
  change(point(), 'Draft');
  change(screen.getByDisplayValue('Engineering'), 'Other');
  click('Revert changes');
  expect(point().value).toBe('');
  expect(screen.getByDisplayValue('Engineering')).toBeTruthy();
});

it('英文搜索找到中文讲解起点，改回原值后保存不覆盖其他主题', async () => {
  mount('zh-CN');
  change(screen.getByRole('searchbox'), 'teaching starting point');
  const point = await screen.findByLabelText('讲解起点');
  change(point, '临时内容');
  change(point, '');
  change(screen.getByLabelText('选择主题'), 'b');
  change(screen.getByLabelText('讲解起点'), '细胞');
  change(screen.getByDisplayValue('Engineering'), '技术背景');
  click('保存更改');
  await waitFor(() => expect(writes).toEqual([{
    backgroundSummary: '技术背景', teachingStarts: [{ subjectId: 'b', startingPoint: '细胞' }],
  }]));
});

it('主题失效后刷新选项，阻止将草稿写到其他主题', async () => {
  mount();
  click('Personalization');
  change(await screen.findByLabelText('Teaching starting point'), 'Only for algebra');
  request.mockResolvedValueOnce(Response.json({}, { status: 404 }))
    .mockResolvedValueOnce(Response.json({
      profile: { backgroundSummary: 'Engineering' },
      teachingStarts: [{ subjectId: 'b', name: 'Biology', slug: 'biology', startingPoint: 'Cells' }],
    }));
  click('Save changes');
  await screen.findByText(/A subject with unsaved changes was deleted/);
  const select = screen.getByLabelText('Choose subject') as HTMLSelectElement;
  expect(select.value).toBe('');
  expect(screen.queryByLabelText('Teaching starting point')).toBeNull();
  change(select, 'b');
  expect(screen.getByDisplayValue('Cells')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
  click('Revert changes');
  expect(screen.queryByText(/A subject with unsaved changes was deleted/)).toBeNull();
  expect(put()).toHaveLength(1);
});

it('缓存缺少新建的当前主题时等待刷新，刷新失败不能编辑其他主题，重试后只写当前主题', async () => {
  client.setQueryData(['profile'], {
    profile: { backgroundSummary: 'Engineering' },
    teachingStarts: [{ subjectId: 'b', name: 'Biology', slug: 'biology', startingPoint: 'Cells' }],
  });
  mount();
  let finish!: (response: Response) => void;
  request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  click('Personalization');
  expect(screen.queryByLabelText('Teaching starting point')).toBeNull();
  await act(async () => finish(Response.json({}, { status: 503 })));
  await screen.findByText('Could not load settings.');
  expect(screen.queryByLabelText('Teaching starting point')).toBeNull();
  expect(put()).toHaveLength(0);
  click('Retry');
  const point = await screen.findByLabelText('Teaching starting point');
  expect((screen.getByLabelText('Choose subject') as HTMLSelectElement).value).toBe('a');
  change(point, 'Only for algebra');
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{
    teachingStarts: [{ subjectId: 'a', startingPoint: 'Only for algebra' }],
  }]));
});

it('一份主题草稿失效时能保留其他主题和个人背景，确认移除失效项后再保存', async () => {
  mount();
  click('Personalization');
  change(await screen.findByLabelText('Teaching starting point'), 'Algebra draft');
  change(screen.getByLabelText('Choose subject'), 'b');
  change(screen.getByLabelText('Teaching starting point'), 'Biology draft');
  change(screen.getByDisplayValue('Engineering'), 'New background');
  request.mockResolvedValueOnce(Response.json({}, { status: 404 }))
    .mockResolvedValueOnce(Response.json({
      profile: { backgroundSummary: 'Engineering' },
      teachingStarts: [{ subjectId: 'b', name: 'Biology', slug: 'biology', startingPoint: 'Cells' }],
    }));
  click('Save changes');
  await screen.findByText(/A subject with unsaved changes was deleted/);
  click('Discard deleted subjects’ drafts');
  expect(screen.getByDisplayValue('Biology draft')).toBeTruthy();
  expect(screen.getByDisplayValue('New background')).toBeTruthy();
  expect(put()).toHaveLength(1);
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{
    backgroundSummary: 'New background', teachingStarts: [{ subjectId: 'b', startingPoint: 'Biology draft' }],
  }]));
});

it.each([false, true])('工作区主题初始化前不默认编辑首项，显式选择优先 %s', async manual => {
  useUIStore.setState({ currentSubjectId: null });
  mount();
  click('Personalization');
  const select = await screen.findByLabelText('Choose subject') as HTMLSelectElement;
  expect(select.value).toBe('');
  expect(screen.queryByLabelText('Teaching starting point')).toBeNull();
  if (manual) {
    change(select, 'b');
    change(screen.getByLabelText('Teaching starting point'), 'Biology draft');
  }
  act(() => useUIStore.setState({ currentSubjectId: 'a' }));
  expect(select.value).toBe(manual ? 'b' : 'a');
  const point = screen.getByLabelText('Teaching starting point') as HTMLTextAreaElement;
  expect(point.value).toBe(manual ? 'Biology draft' : '');
  if (!manual) change(point, 'Algebra draft');
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{
    teachingStarts: [manual
      ? { subjectId: 'b', startingPoint: 'Biology draft' }
      : { subjectId: 'a', startingPoint: 'Algebra draft' }],
  }]));
});

it('搜索服务单选，切换时重置未保存的密钥与移除状态，保存只更新当前服务', async () => {
  data.webSearchConfiguredProviders = ['tavily', 'exa'];
  mount();
  change(search(), '博查');
  const select = screen.getByRole('combobox', { name: 'Search provider' }) as HTMLSelectElement;
  expect(select.value).toBe('tavily');
  expect(Array.from(select.options, o => o.label)).toEqual([
    'Tavily', 'DeepSeek', 'Brave Search', 'Exa', 'Serper', 'Bocha', 'Zhipu',
  ]);
  const input = screen.getByLabelText('API key') as HTMLInputElement;
  fireEvent.click(screen.getByRole('checkbox'));
  change(select, 'deepseek');
  expect(input.disabled).toBe(false);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.getByText(/Saving without one/)).toBeTruthy();
  change(input, 'discard-this-key');
  change(select, 'exa');
  expect(input.value).toBe('');
  expect(screen.getByPlaceholderText('Configured · Leave blank to keep')).toBeTruthy();
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  expect(put()).toHaveLength(0);
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{ webSearchProvider: 'exa' }]));
  await screen.findByText('Saved');
  change(select, 'deepseek');
  expect(input.placeholder).toContain('DeepSeek');
  change(input, ' ds-test-key ');
  click('Save changes');
  await waitFor(() => expect(writes[1]).toEqual({ webSearchProvider: 'deepseek', webSearchAccountRevision: 'ds', webSearchApiKey: 'ds-test-key' }));
  await waitFor(() => expect(input.value).toBe(''));
});

it('编辑中的密钥固定到开始输入时的服务，设置刷新不会改变目标', async () => {
  mount('zh-CN');
  fireEvent.change(screen.getByRole('searchbox', { name: '搜索设置' }), { target: { value: 'Zhipu' } });
  expect(screen.getByRole('option', { name: '智谱' })).toBeTruthy();
  change(screen.getByLabelText('API key'), 'tavily-key');
  act(() => { client.setQueryData(['app-settings'], { ...data, webSearchProvider: 'brave' }); });
  await waitFor(() => expect((screen.getByRole('combobox', { name: '搜索服务' }) as HTMLSelectElement).value).toBe('tavily'));
  click('保存更改');
  await waitFor(() => expect(writes[0]).toEqual({ webSearchProvider: 'tavily', webSearchApiKey: 'tavily-key' }));
});

it.each(['switch', 'clear', 'undo', 'limit'] as const)('撤销搜索草稿后跟随其他窗口的服务选择，单改条数不切回旧服务 %s', async action => {
  mount();
  click('Web search');
  const provider = screen.getByRole('combobox', { name: 'Search provider' }) as HTMLSelectElement;
  if (action === 'switch') {
    change(provider, 'deepseek');
    change(provider, 'tavily');
  } else if (action === 'clear') {
    change(screen.getByLabelText('API key'), 'discard');
    change(screen.getByLabelText('API key'), '');
  } else if (action === 'limit') {
    change(screen.getByRole('spinbutton'), '8');
    change(screen.getByRole('spinbutton'), '5');
  } else {
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('checkbox'));
  }
  expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
  data = { ...data, webSearchProvider: 'exa', webSearchMaxResults: 6 };
  act(() => { client.setQueryData(['app-settings'], data); });
  const limit = screen.getByRole('spinbutton') as HTMLInputElement;
  await waitFor(() => expect(limit.value).toBe('6'));
  expect(provider.value).toBe('exa');
  change(limit, '7');
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{ webSearchMaxResults: 7 }]));
});

it('另一窗口已移除本次要清空的密钥时，刷新后可以直接输入新密钥', async () => {
  mount();
  click('Web search');
  fireEvent.click(screen.getByRole('checkbox'));
  data = { ...data, webSearchConfigured: false, webSearchConfiguredProviders: [] };
  act(() => { client.setQueryData(['app-settings'], data); });
  await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull());
  expect((screen.getByLabelText('API key') as HTMLInputElement).disabled).toBe(false);
  expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
});

it.each(['erase', 'cancel', 'removed', 'selected'] as const)('刷新后才撤销密钥编辑，只保留主动选择的服务 %s', async action => {
  data.webSearchConfiguredProviders = ['tavily', 'brave'];
  mount();
  click('Web search');
  const provider = screen.getByRole('combobox', { name: 'Search provider' }) as HTMLSelectElement;
  const input = screen.getByLabelText('API key') as HTMLInputElement;
  if (action === 'selected') change(provider, 'brave');
  if (action === 'erase' || action === 'selected') change(input, 'new-key');
  else fireEvent.click(screen.getByRole('checkbox'));
  data = {
    ...data, webSearchProvider: 'exa', webSearchMaxResults: 6,
    webSearchConfiguredProviders: action === 'removed' ? ['exa'] : ['tavily', 'brave', 'exa'],
  };
  act(() => { client.setQueryData(['app-settings'], data); });
  const limit = screen.getByRole('spinbutton') as HTMLInputElement;
  await waitFor(() => expect(limit.value).toBe('6'));
  if (action !== 'removed') expect(provider.value).toBe(action === 'selected' ? 'brave' : 'tavily');
  if (action === 'erase' || action === 'selected') change(input, '');
  if (action === 'cancel') fireEvent.click(screen.getByRole('checkbox'));
  expect(provider.value).toBe(action === 'selected' ? 'brave' : 'exa');
  expect(input.disabled).toBe(false);
  change(limit, '7');
  click('Save changes');
  const patch = action === 'selected' ? { webSearchProvider: 'brave', webSearchMaxResults: 7 } : { webSearchMaxResults: 7 };
  await waitFor(() => expect(writes).toEqual([patch]));
});

it('官方连接可用时隐藏独立密钥，切换服务不会把未保存的输入带入搜索账号', async () => {
  data.webSearchConfiguredProviders = ['tavily', 'deepseek'];
  data.webSearchAccountRevisions = { deepseek: 'rev-work' };
  data.webSearchModelAccounts = [
    { provider: 'deepseek', profiles: ['work'], selected: 'work', missing: false, hasIndependentKey: true },
  ];
  mount();
  change(search(), 'Web search');
  change(screen.getByLabelText('API key'), 'discard-me');
  const select = screen.getByLabelText('Search provider');
  change(select, 'deepseek');
  expect(screen.getByText('Using local model account “work”')).toBeTruthy();
  expect(screen.queryByLabelText('API key')).toBeNull();
  expect(screen.queryByRole('checkbox')).toBeNull();
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{ webSearchProvider: 'deepseek', webSearchAccountRevision: 'rev-work' }]));
  await screen.findByText('Saved');
  change(select, 'tavily');
  expect((screen.getByLabelText('API key') as HTMLInputElement).value).toBe('');
});

it('多账号没有默认选项，保存时只提交所选连接及其服务，切换后须重新选择未保存的账号', async () => {
  data.webSearchConfiguredProviders = ['tavily'];
  data.webSearchModelAccounts = [
    { provider: 'deepseek', profiles: ['home', 'work'], missing: false, hasIndependentKey: true },
  ];
  mount();
  change(search(), 'Web search');
  const select = screen.getByLabelText('Search provider');
  change(select, 'deepseek');
  const account = () => screen.getByLabelText('Model account') as HTMLSelectElement;
  expect(account().value).toBe('');
  expect(screen.queryByLabelText('API key')).toBeNull();
  expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
  change(account(), 'home');
  change(select, 'tavily');
  change(select, 'deepseek');
  expect(account().value).toBe('');
  change(account(), 'work');
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{ webSearchProvider: 'deepseek', webSearchAccountRevision: 'ds', webSearchModelProfile: 'work' }]));
});

it('账号失效即使只剩一个也必须重选，不能自动使用旧独立密钥', async () => {
  const state = { provider: 'deepseek', profiles: ['work'], missing: true, hasIndependentKey: true };
  Object.assign(data, { webSearchProvider: 'deepseek', webSearchConfigured: false, webSearchModelAccounts: [state] });
  mount();
  change(search(), 'Web search');
  expect(screen.getByText(/Search is paused/)).toBeTruthy();
  const account = screen.getByLabelText('Model account') as HTMLSelectElement;
  expect(account.value).toBe('');
  change(account, 'work');
  act(() => { client.setQueryData(['app-settings'], { ...data, webSearchModelAccounts: [{ ...state, profiles: [] }] }); });
  const key = await screen.findByLabelText('API key') as HTMLInputElement;
  expect(key.value).toBe('');
  expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByLabelText('Use the saved search key'));
  expect(key.disabled).toBe(true);
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{ webSearchProvider: 'deepseek', webSearchAccountRevision: 'ds', webSearchModelProfile: null }]));
});

it('手选账号全部失效后可明确输入独立密钥', async () => {
  Object.assign(data, {
    webSearchProvider: 'zhipu', webSearchConfigured: false,
    webSearchModelAccounts: [{ provider: 'zhipu', profiles: [], missing: true, hasIndependentKey: false }],
  });
  mount('zh-CN');
  change(screen.getByRole('searchbox'), '联网搜索');
  expect(screen.getByText(/搜索已暂停/)).toBeTruthy();
  change(screen.getByLabelText('API key'), ' replacement ');
  click('保存更改');
  await waitFor(() => expect(writes).toEqual([{
    webSearchProvider: 'zhipu', webSearchAccountRevision: 'glm', webSearchApiKey: 'replacement', webSearchModelProfile: null,
  }]));
});

it('已选服务暂停时仍能单独保存条数，不改服务或恢复账号', async () => {
  Object.assign(data, {
    webSearchProvider: 'deepseek', webSearchConfigured: false,
    webSearchModelAccounts: [{ provider: 'deepseek', profiles: ['team'], missing: true, hasIndependentKey: true }],
  });
  mount();
  click('Web search');
  change(screen.getByRole('spinbutton'), '7');
  expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(false);
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{ webSearchMaxResults: 7 }]));
});

it('暂停时清除独立密钥无需先恢复账号，确认和清除不能同时提交', async () => {
  Object.assign(data, {
    webSearchProvider: 'deepseek', webSearchConfigured: false,
    webSearchModelAccounts: [{ provider: 'deepseek', profiles: [], missing: true, hasIndependentKey: true }],
  });
  mount();
  click('Web search');
  const confirm = screen.getByLabelText('Use the saved search key') as HTMLInputElement;
  fireEvent.click(confirm);
  fireEvent.click(screen.getByLabelText('Remove saved search key'));
  expect(confirm.checked).toBe(false);
  expect((screen.getByLabelText('API key') as HTMLInputElement).disabled).toBe(true);
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{ webSearchProvider: 'deepseek', webSearchAccountRevision: 'ds', webSearchApiKey: '' }]));
});

it('沿用已选账号切换服务时携带预期值，遇到冲突显示新账号再保存', async () => {
  const accounts = (selected: string) => [{
    provider: 'deepseek', profiles: ['home', 'work'], selected, missing: false, hasIndependentKey: false,
  }];
  data.webSearchConfiguredProviders = ['tavily', 'deepseek'];
  data.webSearchModelAccounts = accounts('home');
  data.webSearchAccountRevisions = { deepseek: 'rev-home' };
  mount();
  click('Web search');
  change(screen.getByLabelText('Search provider'), 'deepseek');
  const selected = () => (screen.getByLabelText('Model account') as HTMLSelectElement).value;
  expect(selected()).toBe('home');
  data = { ...data, webSearchModelAccounts: accounts('work'), webSearchAccountRevisions: { deepseek: 'rev-work' } };
  request.mockResolvedValueOnce(Response.json({ error: 'conflict' }, { status: 409 }));
  click('Save changes');
  await waitFor(() => expect(selected()).toBe('work'));
  expect(put()).toHaveLength(1);
  expect(JSON.parse(String(put()[0][1]?.body))).toEqual({ webSearchProvider: 'deepseek', webSearchAccountRevision: 'rev-home' });
  expect((await screen.findByRole('alert')).textContent).toMatch(/billing account/i);
  click('Confirm and save');
  await waitFor(() => expect(writes).toEqual([{ webSearchProvider: 'deepseek', webSearchAccountRevision: 'rev-work' }]));
});

it.each([false, true])('非本机切换时校验原配置，不需要账号名，已有账号 %s', async configured => {
  data.webSearchConfiguredProviders = configured ? ['tavily', 'deepseek'] : ['tavily'];
  data.webSearchAccountRevisions = { deepseek: 'opaque-version' };
  data.webSearchModelAccounts = configured ? [{ provider: 'deepseek', missing: false, hasIndependentKey: true }] : [];
  mount();
  click('Web search');
  change(screen.getByLabelText('Search provider'), 'deepseek');
  expect(screen.queryByLabelText('Model account')).toBeNull();
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{ webSearchProvider: 'deepseek', webSearchAccountRevision: 'opaque-version' }]));
});

it('非本机页面能清除暂停服务的独立密钥，不能改绑或确认启用', async () => {
  Object.assign(data, {
    webSearchProvider: 'deepseek', webSearchConfigured: false,
    webSearchModelAccounts: [{ provider: 'deepseek', missing: true, hasIndependentKey: true, canRemoveIndependentKey: true }],
  });
  mount();
  click('Web search');
  expect(screen.getByText(/Search is paused.*localhost.*choose another account.*confirm a separate search key/)).toBeTruthy();
  expect(screen.queryByLabelText('API key')).toBeNull();
  expect(screen.queryByLabelText('Use the saved search key')).toBeNull();
  fireEvent.click(screen.getByLabelText('Remove saved search key'));
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{ webSearchProvider: 'deepseek', webSearchAccountRevision: 'ds', webSearchApiKey: '' }]));
});

it('非本机切换服务后后台刷新替换了计费账号，必须提示核对', async () => {
  Object.assign(data, {
    webSearchConfiguredProviders: ['tavily', 'deepseek'], webSearchAccountRevisions: { deepseek: 'rev-a' },
    webSearchModelAccounts: [{ provider: 'deepseek', missing: false, hasIndependentKey: false }],
  });
  mount();
  click('Web search');
  change(screen.getByLabelText('Search provider'), 'deepseek');
  change(screen.getByRole('spinbutton'), '9');
  data = { ...data, webSearchAccountRevisions: { deepseek: 'rev-b' } };
  act(() => { client.setQueryData(['app-settings'], data); });
  expect((await screen.findByRole('alert')).textContent).toMatch(/billing account/i);
  expect(put()).toHaveLength(0);
  click('Confirm and save');
  await waitFor(() => expect(writes).toEqual([{
    webSearchProvider: 'deepseek', webSearchAccountRevision: 'rev-b', webSearchMaxResults: 9,
  }]));
});

it('暂停期间勾选的清除在后台刷新后失效，不能误删刚恢复的密钥', async () => {
  Object.assign(data, {
    webSearchProvider: 'deepseek', webSearchConfigured: false, webSearchAccountRevisions: { deepseek: 'paused' },
    webSearchModelAccounts: [{ provider: 'deepseek', profiles: [], missing: true, hasIndependentKey: true }],
  });
  mount();
  click('Web search');
  fireEvent.click(screen.getByLabelText('Remove saved search key'));
  change(screen.getByRole('spinbutton'), '9');
  data = {
    ...data, webSearchConfigured: true, webSearchModelAccounts: [], webSearchAccountRevisions: { deepseek: 'active' },
  };
  act(() => { client.setQueryData(['app-settings'], data); });
  await waitFor(() => expect((screen.getByLabelText('API key') as HTMLInputElement).disabled).toBe(false));
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  expect(screen.getByRole('alert').textContent).toMatch(/billing account/i);
  click('Confirm and save');
  await waitFor(() => expect(writes).toEqual([{ webSearchMaxResults: 9 }]));
});

it('非本机保存遇到 503 后刷新为另一计费账号，重试前必须核对', async () => {
  Object.assign(data, {
    webSearchConfiguredProviders: ['tavily', 'deepseek'], webSearchAccountRevisions: { deepseek: 'rev-a' },
    webSearchModelAccounts: [{ provider: 'deepseek', missing: false, hasIndependentKey: false }],
  });
  mount();
  click('Web search');
  change(screen.getByLabelText('Search provider'), 'deepseek');
  change(screen.getByRole('spinbutton'), '9');
  data = { ...data, webSearchAccountRevisions: { deepseek: 'rev-b' } };
  request.mockResolvedValueOnce(Response.json({ error: 'unavailable' }, { status: 503 }));
  click('Save changes');
  await screen.findByRole('button', { name: 'Confirm and save' });
  expect(screen.getByRole('alert').textContent).toMatch(/billing account/i);
  expect(put()).toHaveLength(1);
  expect(JSON.parse(String(put()[0][1]?.body))).toEqual({
    webSearchProvider: 'deepseek', webSearchAccountRevision: 'rev-a', webSearchMaxResults: 9,
  });
  click('Confirm and save');
  await waitFor(() => expect(writes).toEqual([{
    webSearchProvider: 'deepseek', webSearchAccountRevision: 'rev-b', webSearchMaxResults: 9,
  }]));
});

it.each([false, true])('撤销过期清除后没有其他草稿，说明已撤销，无需点击保存，面板隐藏 %s', async hidden => {
  Object.assign(data, {
    webSearchProvider: 'deepseek', webSearchConfigured: false, webSearchAccountRevisions: { deepseek: 'paused' },
    webSearchModelAccounts: [{ provider: 'deepseek', profiles: [], missing: true, hasIndependentKey: true }],
  });
  mount();
  click('Web search');
  fireEvent.click(screen.getByLabelText('Remove saved search key'));
  if (hidden) click('General');
  expect(screen.getByTitle('Unsaved changes')).toBeTruthy();
  data = {
    ...data, webSearchConfigured: true, webSearchModelAccounts: [], webSearchAccountRevisions: { deepseek: 'active' },
  };
  act(() => { client.setQueryData(['app-settings'], data); });
  await waitFor(() => expect(screen.queryByTitle('Unsaved changes')).toBeNull());
  if (hidden) click('Web search');
  expect((await screen.findByRole('alert')).textContent).toMatch(/discarded.*edit again/i);
  expect(screen.queryByRole('button', { name: 'Confirm and save' })).toBeNull();
  expect((screen.getByRole('button', { name: 'Save changes' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);
  expect(put()).toHaveLength(0);
  fireEvent.click(screen.getByRole('checkbox'));
  click('Save changes');
  await waitFor(() => expect(writes).toEqual([{
    webSearchProvider: 'deepseek', webSearchAccountRevision: 'active', webSearchApiKey: '',
  }]));
});
