import type { NextRequest } from 'next/server';

/** 模型连接名称和选择操作只对回环地址的同源页面开放。 */
export function isLocalModelRequest(request: NextRequest): boolean {
  const host = request.headers.get('host');
  const origin = request.headers.get('origin');
  const site = request.headers.get('sec-fetch-site');
  if (!host || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)
    || (site && site !== 'same-origin')
    || (origin && origin !== request.nextUrl.protocol + '//' + host)
    || (request.method !== 'GET' && (!origin || request.headers.get('content-type')?.split(';')[0] !== 'application/json'))) {
    return false;
  }
  return true;
}
