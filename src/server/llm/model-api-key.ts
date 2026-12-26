import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { assertModelKeyOutsideVault, modelKeyPath } from '../config/private-paths';
import type { ApiProfile } from './config-schema';
import { LLMConfigError } from './errors';

function masterKey(create: boolean): Buffer {
  const file = modelKeyPath();
  assertModelKeyOutsideVault(resolve(process.env.VAULT_PATH ?? './data/vault'), 'models');
  if (create && !lstatSync(file, { throwIfNoEntry: false })) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    // 只在写入时创建。互斥锁外的其他实例也不能覆盖已有密钥。
    try {
      writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size !== 32 || stat.nlink !== 1 ||
    (process.platform !== 'win32' && (stat.mode & 0o077))) throw new Error('keyFile');
  return readFileSync(file);
}

function binding(id: string, profile: ApiProfile) {
  return Buffer.from(JSON.stringify(['weftwise:model-api:v1', id, profile.provider, profile.baseURL]));
}

export function sealApiKey(id: string, profile: ApiProfile, key: string): string {
  try {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', masterKey(true), iv);
    cipher.setAAD(binding(id, profile));
    const encrypted = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
  } catch {
    throw new Error('keyFile');
  }
}

/** 密文只在服务端使用。读取失败绝不退回到其他来源的凭据。 */
export function profileApiKey(id: string, profile: ApiProfile): string | undefined {
  if (!profile.apiConnection) return profile.apiKeyEnv ? process.env[profile.apiKeyEnv] || undefined : undefined;
  const encrypted = profile.apiConnection.encryptedKey;
  if (!encrypted) return undefined;
  try {
    const data = Buffer.from(encrypted, 'base64');
    if (data.length <= 28) throw new Error('invalid');
    const decipher = createDecipheriv('aes-256-gcm', masterKey(false), data.subarray(0, 12));
    decipher.setAAD(binding(id, profile));
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    throw new LLMConfigError('无法读取模型 API 密钥，请检查本机密钥文件或在模型连接中重新填写。');
  }
}
