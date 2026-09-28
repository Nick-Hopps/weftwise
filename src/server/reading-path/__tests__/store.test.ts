import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildReadingPathEntry,
  parseReadingPathFile,
  readingPathRelPath,
  READING_PATH_VERSION,
} from '../store';

describe('parseReadingPathFile', () => {
  it('解析合法文件', () => {
    expect(parseReadingPathFile('{"version":1,"order":["a","b"],"updatedAt":"t"}')).toEqual(['a', 'b']);
  });

  it('缺失 / 非法 JSON / 版本不符 / order 形态错误 → 空清单，不抛', () => {
    expect(parseReadingPathFile(null)).toEqual([]);
    expect(parseReadingPathFile('{bad')).toEqual([]);
    expect(parseReadingPathFile('{"version":99,"order":["a"]}')).toEqual([]);
    expect(parseReadingPathFile('{"version":1,"order":"a"}')).toEqual([]);
  });

  it('过滤非字符串条目', () => {
    expect(parseReadingPathFile('{"version":1,"order":["a",2,null,"b"]}')).toEqual(['a', 'b']);
  });
});

describe('buildReadingPathEntry', () => {
  it('生成 auxiliary reading-path entry，按是否已存在选 create/update', () => {
    const entry = buildReadingPathEntry('music', ['a', 'b'], false, '2026-09-28T00:00:00.000Z');
    expect(entry).toMatchObject({
      action: 'create',
      path: '.llm-wiki/reading-path/music/order.json',
      auxiliary: true,
      auxiliaryKind: 'reading-path',
    });
    expect(JSON.parse(entry.content!)).toEqual({
      version: READING_PATH_VERSION,
      order: ['a', 'b'],
      updatedAt: '2026-09-28T00:00:00.000Z',
    });
    expect(buildReadingPathEntry('music', [], true).action).toBe('update');
  });

  it('路径与 readingPathRelPath 一致', () => {
    expect(readingPathRelPath('music')).toBe('.llm-wiki/reading-path/music/order.json');
  });
});

describe('readReadingPath（读 vault 文件）', () => {
  let dir: string;
  let previousVaultPath: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'reading-path-store-'));
    previousVaultPath = process.env.VAULT_PATH;
    process.env.VAULT_PATH = join(dir, 'vault');
    vi.resetModules();
  });

  afterEach(() => {
    process.env.VAULT_PATH = previousVaultPath;
    rmSync(dir, { recursive: true, force: true });
  });

  it('文件不存在 → { order: [], exists: false }', async () => {
    const { readReadingPath } = await import('../store');
    expect(readReadingPath('music')).toEqual({ order: [], exists: false });
  });

  it('读取既有文件', async () => {
    const target = join(dir, 'vault', '.llm-wiki', 'reading-path', 'music');
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'order.json'), '{"version":1,"order":["x","y"],"updatedAt":"t"}');
    const { readReadingPath } = await import('../store');
    expect(readReadingPath('music')).toEqual({ order: ['x', 'y'], exists: true });
  });
});
