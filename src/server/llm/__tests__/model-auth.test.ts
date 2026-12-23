import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cancelLogin, disconnectCodex, getConnections, loginState, startLogin } from '../model-auth';

let dir: string;
function fake(name: string, code: string) {
  writeFileSync(join(dir, name), '#!' + process.execPath + '\n' + code, { mode: 0o700 });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'model-auth-'));
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  vi.stubEnv('PATH', dir);
  vi.stubEnv('CODEX_HOME', join(dir, 'terminal'));
  vi.stubEnv('WIKI_API_KEY', 'private');
  for (const key of ['ANTHROPIC_BASE_URL','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_OAUTH_TOKEN','CLAUDE_CONFIG_DIR']) {
    vi.stubEnv(key, undefined);
  }
  fake('claude', `console.log(JSON.stringify({loggedIn:true,authMethod:'api_key_helper',email:'private'}))`);
  fake('codex', `
    const args = process.argv.slice(2);
    const home = process.env.CODEX_HOME;
    const fs = require('node:fs');
    if (process.env.WIKI_API_KEY) process.exit(23);
    if (args[0] === 'login') {
      if (home.endsWith('terminal')) { console.error('Logged in using an API key - private'); process.exit(0) }
      console.error('Not logged in'); process.exit(1);
    }
    if (!home.endsWith('/data/codex-home')) process.exit(42);
    if (args[0] === 'logout') {
      fs.writeFileSync(home+'/logout', 'ok'); process.exit(0);
    }
    if (args[0] !== 'app-server' || process.cwd() === home) process.exit(2);
    const send = x => console.log(JSON.stringify(x));
    const scenario = fs.readFileSync(home+'/../../scenario','utf8');
    let loggedIn = false;
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {method,id,params} = JSON.parse(line);
      if (scenario === 'hold-'+id) {
        fs.writeFileSync(home+'/held','1');
        if (id === 4) {
          const timer = setInterval(() => {
            if (!fs.existsSync(home+'/release')) return;
            clearInterval(timer);
            send({id,result:{account:{type:'chatgpt'}}});
          }, 10);
        }
        return;
      }
      if (method === 'initialize') send({id, result:{}});
      if (method === 'account/read') send({id, result:{account: loggedIn ? {type:'chatgpt',email:'private'} : null}});
      if (method === 'account/login/start' && params.type === 'chatgpt') {
        send({id, result:{type:'chatgpt',loginId:'a',authUrl:scenario === 'bad' ? 'https://auth.openai.com.evil.test/private' : 'https://auth.openai.com/oauth/authorize?state=ok'}});
        send({method:'account/login/completed',params:{loginId:'other',success:true}});
        if (scenario === 'wait' || scenario === 'late') return;
        loggedIn = scenario === 'ok';
        send({method:'account/login/completed',params:{loginId:'a',success:scenario !== 'fail',error:'private'}});
      }
      if (method === 'account/login/cancel' && params.loginId === 'a') {
        if (scenario === 'late') {
          loggedIn = true;
          return send({id,result:{status:'notFound'}});
        }
        fs.writeFileSync(home+'/cancel','ok'); send({id,result:{status:'canceled'}});
      }
    });
  `);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { force: true, recursive: true });
});

function start(scenario: string, timeout?: number) {
  writeFileSync(join(dir, 'scenario'), scenario);
  return startLogin(timeout);
}

it('状态仅返回脱敏的账号类型，退出只操作专用目录', async () => {
  expect(await getConnections()).toEqual({ agy: 'missing', personal: 'api', claude: 'api', dedicated: 'signedOut' });
  expect(statSync(join(dir,'data/codex-home')).mode & 0o777).toBe(0o700);
  await disconnectCodex();
  expect(readFileSync(join(dir,'data/codex-home/logout'),'utf8')).toBe('ok');
});
it('未安装、命令异常和登录信息缺失各自独立', async () => {
  rmSync(join(dir,'claude'));
  fake('codex', 'console.error("private");process.exit(2)');
  expect(await getConnections()).toEqual({ agy: 'missing', personal: 'error', dedicated: 'error', claude: 'missing' });
});
it.each([['ok','connected'],['fail','failed'],['unconfirmed','failed']])('完成通知后重新验证账号 %s', async (scenario, expected) => {
  const result = await start(scenario);
  expect(result.url).toBe('https://auth.openai.com/oauth/authorize?state=ok');
  await vi.waitFor(() => expect(loginState(result.id)).toBe(expected));
});
it('拒绝伪造登录地址和原始错误详情', async () => {
  await expect(start('bad')).rejects.toThrow('login_failed');
});
it('只允许一笔授权，取消限定到当前会话并通知 CLI', async () => {
  const { id } = await start('wait');
  expect(loginState(id)).toBe('pending');
  expect(await getConnections()).toMatchObject({pending:id});
  await expect(startLogin()).rejects.toThrow('busy');
  await expect(disconnectCodex()).rejects.toThrow('busy');
  await expect(cancelLogin('other')).rejects.toThrow('expired');
  expect(await Promise.all([cancelLogin(id), cancelLogin(id)])).toEqual(['cancelled','cancelled']);
  expect(loginState(id)).toBe('cancelled');
  expect(readFileSync(join(dir,'data/codex-home/cancel'),'utf8')).toBe('ok');
});
it('取消请求到达前已完成授权时重新核对账号', async () => {
  const { id } = await start('late');
  expect(await cancelLogin(id)).toBe('connected');
  expect(loginState(id)).toBe('connected');
});
it('账号复核期间取消会等待真实终态，重复请求也返回同一结果', async () => {
  const { id } = await start('hold-4');
  const home = join(dir, 'data/codex-home');
  await vi.waitFor(() => expect(existsSync(join(home, 'held'))).toBe(true));
  const cancellation = cancelLogin(id);
  writeFileSync(join(home,'release'), '1');
  expect(await cancellation).toBe('connected');
  expect(await cancelLogin(id)).toBe('connected');
  expect(loginState(id)).toBe('connected');
});
it.each([1, 2, 3])('第 %i 次握手期间通过另一页面取消，不再返回登录链接', async step => {
  const original = start('hold-' + step).then(() => 'has-url', (err: Error) => err.message);
  await vi.waitFor(() => expect(existsSync(join(dir, 'data/codex-home/held'))).toBe(true));
  const { pending } = await getConnections();
  expect(pending).toBeTruthy();
  expect(await cancelLogin(pending!)).toBe('cancelled');
  expect(await original).toBe('cancelled');
  expect(loginState(pending!)).toBe('cancelled');
  await disconnectCodex();
});
it('授权超时关闭并释放进程', async () => {
  const { id } = await start('wait', 100);
  await vi.waitFor(() => expect(loginState(id)).toBe('expired'));
  await disconnectCodex();
});

it.skipIf(process.platform === 'win32')('授权超时清理持有输出管道的子进程并释放登录互斥', async () => {
  // 模拟启动器转交 stdio。子进程忽略 SIGTERM 且在握手后继续持有管道。
  fake('codex', `
    const child = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(`
      process.on('SIGTERM',()=>{});
      require('node:fs').writeFileSync(process.env.CODEX_HOME+'/descendant.pid', String(process.pid));
      setTimeout(()=>process.exit(0),3500);
      require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
        const {id}=JSON.parse(line);
        if (!id) return;
        const result=id===1 ? {} : id===2 ? {account:null}
          : {type:'chatgpt',loginId:'id',authUrl:'https://auth.openai.com/test'};
        console.log(JSON.stringify({id,result}));
      });
    `)}], {stdio:'inherit'});
    child.once('exit',()=>process.exit(0));
  `);
  const {id} = await start('wait',80);
  await vi.waitFor(() => expect(loginState(id)).toBe('expired'), {timeout:2200});
  const pid = Number(readFileSync(join(dir,'data/codex-home/descendant.pid'),'utf8'));
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/));
  fake('codex','process.exit(0)');
  await disconnectCodex();
},8000);

it('识别 Claude 网关，不泄露地址和环境令牌', async () => {
  vi.stubEnv('ANTHROPIC_BASE_URL','https://private.test');
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN','private');
  const status = await getConnections();
  expect(status.claude).toBe('external');
  expect(JSON.stringify(status)).not.toContain('private');
});

it.skipIf(process.platform === 'win32')('注销超时清理启动器转交的子进程', async () => {
  fake('codex', `
    const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>process.exit(0),3000)'], {stdio:'inherit'});
    require('node:fs').writeFileSync(process.env.CODEX_HOME+'/logout.pid', String(child.pid));
    child.once('exit',()=>process.exit(0));
  `);
  await expect(disconnectCodex(1500)).rejects.toThrow('logout_failed');
  const pid = Number(readFileSync(join(dir,'data/codex-home/logout.pid'),'utf8'));
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/));
},8000);

it.each([[0, 'connected'], [1, 'signedOut'], [2, 'error']] as const)('agy 仅查询登录退出码 %i', async (code, expected) => {
  fake('agy', `
    if (process.argv.slice(2).join(' ') !== 'login --status') process.exit(3);
    console.log('private');
    process.exit(${code});
  `);
  const result = await getConnections();
  expect(result.agy).toBe(expected);
  expect(JSON.stringify(result)).not.toContain('private');
});
