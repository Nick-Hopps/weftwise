import { describe, expect, it } from 'vitest';
import { syncLockfileVersion } from '../sync-lockfile-version';

const lock = (version: string, rootVersion = version) =>
  `${JSON.stringify(
    {
      name: 'weftwise',
      version,
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { name: 'weftwise', version: rootVersion, dependencies: { ai: '^5.0.0' } },
        'node_modules/ai': { version: '5.0.210' },
      },
    },
    null,
    2,
  )}\n`;

describe('syncLockfileVersion', () => {
  it('同步顶层 version 与根包 packages[""].version，其余字节不变', () => {
    const out = syncLockfileVersion(lock('0.139.0'), '0.145.1');
    expect(out).toBe(lock('0.145.1'));
  });

  it('不碰依赖条目里的 version', () => {
    const out = syncLockfileVersion(lock('0.1.0'), '0.2.0')!;
    expect(JSON.parse(out).packages['node_modules/ai'].version).toBe('5.0.210');
  });

  it('已经一致时返回 null（无需写盘）', () => {
    expect(syncLockfileVersion(lock('0.145.1'), '0.145.1')).toBeNull();
  });

  it('只有根包落后时也会同步', () => {
    expect(syncLockfileVersion(lock('0.145.1', '0.139.0'), '0.145.1')).toBe(lock('0.145.1'));
  });

  it('不是合法 JSON 时返回 null，不抛错', () => {
    expect(syncLockfileVersion('{ not json', '1.0.0')).toBeNull();
  });

  it('没有 packages[""] 的旧格式只改顶层 version', () => {
    const old = `${JSON.stringify({ name: 'x', version: '0.1.0', lockfileVersion: 1, dependencies: {} }, null, 2)}\n`;
    expect(JSON.parse(syncLockfileVersion(old, '0.2.0')!)).toEqual({ name: 'x', version: '0.2.0', lockfileVersion: 1, dependencies: {} });
  });
});
