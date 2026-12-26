import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { MODEL_OAUTH_PROVIDERS } from '@/lib/contracts';

export const runtime = 'nodejs';

// 跨站跳回时不会携带 Strict 会话。GET 只提供无应用数据的静态中转页，
// 在同源页面清除查询串后，由既有模型管理 POST 做鉴权、CSRF 与授权会话校验。
export async function GET(_request: Request, context: { params: Promise<{ provider: string }> }) {
  const provider = z.enum(MODEL_OAUTH_PROVIDERS).safeParse((await context.params).provider);
  if (!provider.success) return new Response(null, { status: 404 });
  const nonce = randomBytes(18).toString('base64');
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Weftwise · OAuth</title><p id="result" role="status">Weftwise · OAuth…</p>
<script nonce="${nonce}">
const query = new URLSearchParams(location.search);
history.replaceState(null, '', location.pathname);
const zh = navigator.language.startsWith('zh');
const show = ok => {
  document.getElementById('result').textContent = ok
    ? (zh ? '连接成功。可以关闭此页并返回织识。' : 'Connected. Close this tab and return to Weftwise.')
    : (zh ? '未完成授权。请返回织识查看连接状态。' : 'Sign-in incomplete. Return to Weftwise to check the connection.');
};
const one = k => query.getAll(k).length === 1 ? query.get(k) : null;
const state = one('state');
const code = query.has('error') ? null : one('code');
if (!state || (!code && !query.has('error'))) show(false);
else fetch('/api/settings/models', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ action: 'oauthFinish', provider: '${provider.data}', state, code })
}).then(r => r.json()).then(data => show(data.state === 'connected')).catch(() => show(false));
</script>`, { headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; script-src 'nonce-" + nonce + "'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  } });
}
