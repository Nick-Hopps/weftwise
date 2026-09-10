/**
 * 探针：捕获某个 provider 在流式 error part 里塞的**真实载荷形态**。
 *
 * 原为一次性取证脚本，保留复用——对任一 provider 打一发即可看到它的 error part 到底
 * 是 Error、裸对象还是裸字符串，这个事实决定 `normalizeStreamErrorPayload` 的探测顺序，
 * 而 SDK 各 provider 之间并不一致（见 spec 第一节表格）。换 provider 时改下面两个常量。
 *
 * 背景：`stream-aggregate.ts::drainFullStream` 把 `part.error` 原样上抛，而 SDK 对该字段
 * 不做类型保证。lint job 7a773087 三连失败时它被 `String(error)` 压成了 `[object Object]`，
 * 载荷长什么样至今是推测。归一化的字段探测名单依赖这个事实，所以先测再写。
 *
 * 刻意不走项目的路由层：llm-config.json 与 .env.local 都是 gitignored，worktree 里没有；
 * 且此处要探的就是那个具体网关，硬编码比读配置更诚实。
 *
 * 用法：npx tsx scripts/probe-stream-error.ts
 */
import fs from 'fs';
import path from 'path';
import { createOpenAI } from '@ai-sdk/openai';
import { streamObject } from 'ai';
import { z } from 'zod';

// 故障中的网关（与 llm-config.json 里 lint 任务原路由一致）
const BASE_URL = 'http://103.85.25.158:8080/v1';
const MODEL = 'gpt-5.6-terra';
// 真实 job 约 57s 由网关关流；探针必须等得比它久，否则看到的是自己的 abort 而非网关的 error part
const TIMEOUT_MS = 120_000;

/** 从 cwd 逐级向上找 .env.local（worktree 在 <repo>/.claude/worktrees/<name> 下，文件在 repo 根） */
function loadApiKey(): string {
  if (process.env.OPENAI_API_KEY) return process.env.OPENAI_API_KEY;

  let dir = process.cwd();
  for (;;) {
    const candidate = path.join(dir, '.env.local');
    if (fs.existsSync(candidate)) {
      for (const line of fs.readFileSync(candidate, 'utf8').split('\n')) {
        const m = /^OPENAI_API_KEY=(.*)$/.exec(line.trim());
        if (m) return m[1].replace(/^["']|["']$/g, '');
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('OPENAI_API_KEY not found in env or any ancestor .env.local');
}

/** 把任意载荷的形态打印全：类型、原型、自有键、可枚举键、全文序列化 */
function dumpPayload(label: string, payload: unknown): void {
  console.log(`\n===== ${label} =====`);
  console.log('typeof            :', typeof payload);
  console.log('is Error instance :', payload instanceof Error);
  console.log('constructor       :', (payload as { constructor?: { name?: string } })?.constructor?.name ?? '(none)');

  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    console.log('Object.keys       :', JSON.stringify(Object.keys(obj)));
    console.log('getOwnPropertyNames:', JSON.stringify(Object.getOwnPropertyNames(obj)));
    // Error 的 message/name/stack 不可枚举，JSON.stringify 看不见，单独打
    for (const k of ['name', 'message', 'code', 'type', 'statusCode', 'status', 'error', 'cause', 'data']) {
      if (k in obj) console.log(`  .${k.padEnd(15)}:`, inspectShallow(obj[k]));
    }
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(payload, null, 2) ?? String(payload);
  } catch (err) {
    serialized = `<JSON.stringify threw: ${err instanceof Error ? err.message : String(err)}>`;
  }
  console.log('JSON.stringify    :', serialized.length > 4000 ? `${serialized.slice(0, 4000)}…` : serialized);
  console.log('String()          :', String(payload));
}

function inspectShallow(v: unknown): string {
  if (v === null || v === undefined) return String(v);
  if (typeof v === 'object') {
    try {
      return `${(v as { constructor?: { name?: string } })?.constructor?.name ?? 'object'} ${JSON.stringify(v)?.slice(0, 300)}`;
    } catch {
      return '<unserializable object>';
    }
  }
  return `${typeof v} ${String(v).slice(0, 300)}`;
}

async function main(): Promise<void> {
  const apiKey = loadApiKey();
  console.log(`probing ${BASE_URL} · model=${MODEL} · timeout=${TIMEOUT_MS}ms`);
  console.log(`key: ${apiKey.slice(0, 5)}…${apiKey.slice(-3)} (len=${apiKey.length})`);

  const provider = createOpenAI({ apiKey, baseURL: BASE_URL });
  const controller = new AbortController();
  const timer = setTimeout(() => {
    console.log(`\n[probe] local timeout ${TIMEOUT_MS}ms reached — aborting`);
    controller.abort();
  }, TIMEOUT_MS);

  const t0 = Date.now();
  const result = streamObject({
    model: provider(MODEL),
    schema: z.object({ ok: z.boolean() }),
    system: 'Reply with structured output only.',
    prompt: 'Return {"ok": true}.',
    maxOutputTokens: 64,
    temperature: 0,
    maxRetries: 0, // 不让 SDK 自己重试，我们要看第一手的错误
    abortSignal: controller.signal,
  });

  let partCount = 0;
  try {
    for await (const part of result.fullStream as AsyncIterable<{ type: string; error?: unknown }>) {
      partCount += 1;
      const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(`[${elapsed}s] part #${partCount}: type=${part.type}`);
      if (part.type === 'error') {
        dumpPayload(`error part #${partCount} payload`, part.error);
      }
    }
    console.log(`\nfullStream 正常结束，共 ${partCount} 个 part，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (err) {
    // 迭代自身抛出（致命传输错误 / abort）也是我们关心的形态之一
    console.log(`\nfullStream 迭代在 ${((Date.now() - t0) / 1000).toFixed(1)}s 抛出：`);
    dumpPayload('thrown from fullStream iteration', err);
  } finally {
    clearTimeout(timer);
  }

  // object promise 的 reject 形态（NoObjectGeneratedError 走这条）
  try {
    const obj = await result.object;
    console.log('\nresult.object resolved:', JSON.stringify(obj));
  } catch (err) {
    dumpPayload('result.object rejection', err);
  }
}

main().catch((err) => {
  dumpPayload('main() uncaught', err);
  process.exit(1);
});
