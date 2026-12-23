import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GET, POST, PUT } from '../route';
import { discoverModelClis } from '@/server/llm/model-discovery';
import { readModels, updateModels } from '@/server/llm/model-settings';
import { cancelLogin, startLogin, getConnections, disconnectCodex } from '@/server/llm/model-auth';

vi.mock('@/server/llm/model-discovery', () => ({ discoverModelClis: vi.fn() }));
vi.mock('@/server/llm/model-settings', () => ({ readModels: vi.fn(), updateModels: vi.fn() }));
vi.mock('@/server/llm/model-auth', () => ({
  getConnections:vi.fn(), startLogin:vi.fn(), cancelLogin:vi.fn(), loginState:()=>'pending', disconnectCodex:vi.fn(),
}));
function request(method: string, body?: object, headers: Record<string,string> = {}, host = 'localhost:3000') {
  return new NextRequest('http://' + host + '/api/settings/models', {
    method, body: body && JSON.stringify(body),
    headers:{ host, origin:'http://' + host, 'content-type':'application/json', ...headers },
  });
}
beforeEach(() => {
  vi.stubEnv('WIKI_API_KEY','');
  vi.clearAllMocks();
});
afterEach(() => { vi.unstubAllEnvs(); });

it('模型管理要求本机同源，即使本地开发也拒绝跨站和未知操作', async () => {
  for (const headers of [{origin:'http://other.test'},{origin:''},{'content-type':'text/plain'}] as Record<string,string>[]) {
    expect((await POST(request('POST',{action:'start'}, headers))).status).toBe(403);
  }
  expect((await PUT(request('PUT',{}, {origin:'http://other.test'}))).status).toBe(403);
  expect((await GET(request('GET',undefined,{},'example.com'))).status).toBe(403);
  expect((await POST(request('POST',{action:'start', command:'sh'}))).status).toBe(400);
  expect((await POST(request('POST',{action:'logout', target:'personal'}))).status).toBe(400);
  expect(startLogin).not.toHaveBeenCalled();
  expect(disconnectCodex).not.toHaveBeenCalled();
  expect(updateModels).not.toHaveBeenCalled();
});

it('所有操作先鉴权，读取配置不启动 CLI，响应禁止缓存', async () => {
  vi.stubEnv('WIKI_API_KEY','test');
  expect((await GET(request('GET'))).status).toBe(401);
  expect((await POST(request('POST',{action:'start'}))).status).toBe(401);
  expect((await PUT(request('PUT',{}))).status).toBe(401);
  vi.mocked(readModels).mockReturnValue({profiles:[],routes:[],exists:false,revision:'rev'});
  const response = await GET(request('GET',undefined,{authorization:'Bearer test'}));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  expect(getConnections).not.toHaveBeenCalled();
});

it('授权、刷新和取消互相独立，不回显服务器异常', async () => {
  const id = 'f34db827-c262-47a2-8993-7f53b5b260d0';
  vi.mocked(startLogin).mockResolvedValue({ id, url:'https://auth.openai.com/authorize' });
  const post = (action:string, extra={}) => POST(request('POST',{action,...extra}));
  expect(await (await post('start')).json()).toMatchObject({id});
  expect(await (await post('poll',{id})).json()).toEqual({state:'pending'});
  expect((await post('cancel',{id})).status).toBe(200);
  expect(cancelLogin).toHaveBeenCalledWith(id);
  vi.mocked(getConnections).mockRejectedValueOnce(new Error('private'));
  expect(await (await post('status')).text()).not.toContain('private');
  vi.mocked(updateModels).mockImplementationOnce(() => { throw new Error('conflict'); });
  expect((await PUT(request('PUT',{}))).status).toBe(409);
});

it.each(['127.0.0.1:4382','[::1]:4382'])('启用登录后以浏览器实际的同源回环地址校验 %s', async host => {
  vi.stubEnv('WIKI_API_KEY','test');
  const headers = {cookie:'wiki_session=' + (await import('node:crypto')).createHash('sha256').update('test').digest('hex')};
  vi.mocked(getConnections).mockResolvedValue({dedicated:'signedOut',personal:'subscription',claude:'api',agy:'connected'});
  expect((await POST(request('POST',{action:'status'},headers,host))).status).toBe(200);
  const foreign = {...headers, origin:'http://localhost:4382'};
  expect((await POST(request('POST',{action:'status'},foreign,host))).status).toBe(403);
});

it('区分占锁与版本已变，取消接口返回真实的登录终态', async () => {
  vi.mocked(updateModels).mockImplementationOnce(() => { throw new Error('locked'); });
  const response = await PUT(request('PUT',{}));
  expect(response.status).toBe(423);
  expect(await response.json()).toEqual({error:'locked'});
  vi.mocked(cancelLogin).mockResolvedValueOnce('connected');
  const cancel = await POST(request('POST',{action:'cancel',id:'f34db827-c262-47a2-8993-7f53b5b260d0'}));
  expect(await cancel.json()).toEqual({state:'connected'});
});

it('只允许本机同源发现固定 CLI，拒绝额外参数，扫描不触发登录或账号探测', async () => {
  const body = { action: 'discover' };
  expect((await POST(request('POST', body, {}, 'example.com'))).status).toBe(403);
  expect((await POST(request('POST', body, { origin: 'http://other.test' }))).status).toBe(403);
  expect((await POST(request('POST', { ...body, command: 'custom' }))).status).toBe(400);
  vi.stubEnv('WIKI_API_KEY', 'test');
  expect((await POST(request('POST', body))).status).toBe(401);
  expect(discoverModelClis).not.toHaveBeenCalled();
  vi.mocked(discoverModelClis).mockResolvedValue({ installed: ['codex', 'agy'] });
  const result = await POST(request('POST', body, { authorization: 'Bearer test' }));
  expect(await result.json()).toEqual({ installed: ['codex', 'agy'] });
  expect(result.headers.get('cache-control')).toContain('no-store');
  expect(getConnections).not.toHaveBeenCalled();
  expect(startLogin).not.toHaveBeenCalled();
});
