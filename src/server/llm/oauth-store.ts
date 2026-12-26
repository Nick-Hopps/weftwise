import Database from 'better-sqlite3';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ModelOAuthProvider } from '@/lib/contracts';
import { assertCredentialsOutsideVault, modelOAuthHome } from '../config/codex-home';

export interface OAuthCredential {
  binding: string;
  token: string;
  refresh?: string;
  expires?: number;
}

// 每家独立文件，Web 与 Worker 争用刷新权时不占 Wiki 写锁。只读探测不得创建目录或密钥。
function open(provider: ModelOAuthProvider, create: boolean) {
  // 与 env.ts 的 Zod default 一致，空串解析为当前目录，仅未设置时使用默认值。
  assertCredentialsOutsideVault(process.env.VAULT_PATH ?? './data/vault', 'oauth');
  const dir = modelOAuthHome();
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const home = lstatSync(dir, { throwIfNoEntry: false });
  if (!home && !create) return;
  if (!home?.isDirectory() || (process.platform !== 'win32' && home.mode & 0o077)) throw new Error('storage');
  const file = join(dir, provider + '.db');
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat && !create) return;
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('storage');
  const db = new Database(file, { timeout: 0, fileMustExist: !create });
  try {
    if (create) db.exec('CREATE TABLE IF NOT EXISTS account(id INTEGER PRIMARY KEY CHECK(id=1), value BLOB NOT NULL)');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function key(create: boolean) {
  const file = join(modelOAuthHome(), 'key');
  if (create && !lstatSync(file, { throwIfNoEntry: false })) {
    try { writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size !== 32 ||
      (process.platform !== 'win32' && stat.mode & 0o077)) throw new Error('storage');
  return readFileSync(file);
}

function encode(provider: ModelOAuthProvider, value: OAuthCredential, create: boolean) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(create), iv);
  cipher.setAAD(Buffer.from(provider));
  const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export class UnreadableCredential extends Error {}

function read(db: Database.Database, provider: ModelOAuthProvider): OAuthCredential | undefined {
  const bytes = db.prepare('SELECT value FROM account WHERE id=1').pluck().get() as Buffer | undefined;
  if (!bytes) return;
  // 仅在已安全打开的库中确定存在记录时，允许用户确认移除无法解密的授权。
  let secret: Buffer;
  try { secret = key(false); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new UnreadableCredential();
    throw error;
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(provider));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
  } catch { throw new UnreadableCredential(); }
}

export function readCredential(provider: ModelOAuthProvider) {
  const db = open(provider, false);
  if (!db) return;
  try { return read(db, provider); }
  finally { db.close(); }
}

export function connectCredential(provider: ModelOAuthProvider, value: OAuthCredential) {
  const db = open(provider, true)!;
  try {
    // 已有账号只能由用户主动断开，其他 Web 实例也不能覆盖。
    db.prepare('INSERT INTO account VALUES (1, ?)').run(encode(provider, value, true));
  } finally { db.close(); }
}

export function disconnectCredential(provider: ModelOAuthProvider) {
  const db = open(provider, false);
  if (!db) return;
  try { db.prepare('DELETE FROM account').run(); }
  finally { db.close(); }
}

// 刷新令牌可能轮换。在专属库中持写锁，等待者异步让出事件循环，拿锁后重读。
// 断开正在刷新中的账号会返回 busy，避免已断开的授权被迟到的刷新结果恢复。
export async function refreshCredential(
  provider: ModelOAuthProvider,
  update: (current: OAuthCredential) => Promise<OAuthCredential>,
) {
  const db = open(provider, false);
  if (!db) throw new Error('signedOut');
  // 读者可能在换发期间取得共享锁。提交遇忙只重试原事务，不能再次向服务商换发。
  const waitForLock = async (statement: 'BEGIN IMMEDIATE' | 'COMMIT') => {
    const deadline = Date.now() + 15_000;
    while (true) {
      try { db.exec(statement); return; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'SQLITE_BUSY' || Date.now() >= deadline) throw error;
        await delay(100);
      }
    }
  };
  try {
    await waitForLock('BEGIN IMMEDIATE');
    const current = read(db, provider);
    if (!current) throw new Error('signedOut');
    const next = await update(current);
    if (next !== current) db.prepare('UPDATE account SET value=? WHERE id=1').run(encode(provider, next, false));
    await waitForLock('COMMIT');
    return next;
  } finally { db.close(); }
}
