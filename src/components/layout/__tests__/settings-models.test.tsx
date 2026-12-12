// @vitest-environment jsdom
import '@/test/local-storage-shim';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createI18n } from '@/lib/i18n/translator';
import { SettingsModels } from '../settings-models';

vi.mock('@/components/i18n-provider', () => ({ useI18n: () => createI18n('en') }));
const send = vi.fn();
vi.mock('@/lib/api-fetch', () => ({ useApiFetch: () => send }));
const defaultRoute = { task:'defaults', profile:'api', model:'m', source:'default' };
const data = {
  exists:true, revision:'rev',
  profiles:[
    { id:'api',provider:'google',models:['m'] },
    { id:'local-codex',provider:'codex-cli',connection:'personal',models:[] },
    { id:'weftwise-codex',provider:'codex-cli',connection:'dedicated',models:[] },
  ],
  routes:[defaultRoute, { ...defaultRoute,task:'query',source:'inherit' }, { ...defaultRoute,task:'embedding',locked:true }],
};
const changes: object[] = [];
function mount() {
  render(<QueryClientProvider client={new QueryClient()}><SettingsModels /></QueryClientProvider>);
}
beforeEach(() => {
  changes.length = 0;
  vi.spyOn(window,'open').mockImplementation(() => null);
  send.mockImplementation(async (_url, init) => {
    if (!init?.body) return Response.json(data);
    const body = JSON.parse(init.body);
    changes.push(body);
    if (init.method === 'PUT') return Response.json({ error:'conflict' },{status:409});
    switch (body.action) {
      case 'status': return Response.json({personal:'subscription',dedicated:'signedOut',claude:'external'});
      case 'start': return Response.json({id:'test',url:'https://auth.openai.com/oauth/authorize'});
      case 'cancel': return Response.json({state:'cancelled'});
      default: return Response.json({state:'pending'});
    }
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('只在点击后发起授权，提供可重开的官方链接和取消操作', async () => {
  mount();
  const start = await screen.findByRole('button',{name:'Connect'});
  expect(changes).toEqual([{action:'status'}]);
  fireEvent.click(start);
  expect((await screen.findByRole('link',{name:'Continue in browser'})).getAttribute('href')).toBe('https://auth.openai.com/oauth/authorize');
  fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
  await waitFor(() => expect(changes).toContainEqual({action:'cancel',id:'test'}));
  expect(changes.some(c => 'selection' in c)).toBe(false);
});
it('挑选本地模型前不写文件，保存提交修订号，冲突保留草稿并提示重载', async () => {
  mount();
  fireEvent.click(await screen.findByRole('button',{name:'Edit query'}));
  expect(screen.getByText(/skill.*override/i)).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Edit embedding'})).toBeNull();
  fireEvent.change(screen.getByLabelText('Provider'),{target:{value:'local-codex'}});
  const field = screen.getByLabelText('Model') as HTMLInputElement;
  expect(field.value).toBe('default');
  fireEvent.change(field,{target:{value:'demo'}});
  expect(changes.some(c => 'selection' in c)).toBe(false);
  fireEvent.click(screen.getByRole('button',{name:'Save'}));
  expect((await screen.findByRole('alert')).textContent).toContain('changed');
  expect(field.value).toBe('demo');
  expect(changes).toContainEqual({ task:'query',revision:'rev',selection:{profile:'local-codex',model:'demo'} });
});

it('取消晚于实际授权时提示已经连接，不能误报已取消', async () => {
  mount();
  fireEvent.click(await screen.findByRole('button',{name:'Connect'}));
  const cancel = await screen.findByRole('button',{name:'Cancel'});
  send.mockResolvedValueOnce(Response.json({state:'connected'}))
    .mockResolvedValueOnce(Response.json({personal:'signedOut',dedicated:'subscription',claude:'external'}));
  fireEvent.click(cancel);
  await screen.findByRole('button',{name:'Disconnect'});
  expect(screen.getByRole('status').textContent).toMatch(/already connected/i);
});
it('占锁时保留草稿并允许重试，不提示重新加载', async () => {
  mount();
  fireEvent.click(await screen.findByRole('button',{name:'Edit query'}));
  send.mockResolvedValueOnce(Response.json({error:'locked'},{status:423}));
  fireEvent.click(screen.getByRole('button',{name:'Save'}));
  expect((await screen.findByRole('alert')).textContent).toMatch(/being saved/i);
  expect(screen.queryByRole('button',{name:'Reload'})).toBeNull();
  expect(screen.getByRole('button',{name:'Save'})).toBeTruthy();
});
