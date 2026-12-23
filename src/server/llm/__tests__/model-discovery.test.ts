import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { discoverModelClis } from '../model-discovery';

afterEach(() => {
  vi.unstubAllEnvs();
});

it('PATH 为空时不探测工作目录', async () => {
  vi.stubEnv('PATH', delimiter + '.' + delimiter);
  expect(await discoverModelClis()).toEqual({ installed: [] });
});

it.skipIf(process.platform === 'win32')(
  '仅返回白名单中可执行的文件，处理符号链接、重复目录和权限，不运行工具',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'model-discovery-'));
    try {
      const second = join(dir, 'bin');
      mkdirSync(second);
      const marker = join(dir, 'ran');
      const body = '#!/bin/sh\n: > "' + marker + '"\n';
      writeFileSync(join(dir, 'codex'), body, { mode: 0o600 });
      writeFileSync(join(dir, 'vibe'), body, { mode: 0o600 });
      mkdirSync(join(dir, 'kimi'));
      symlinkSync(join(dir, 'missing'), join(dir, 'opencode'));
      writeFileSync(join(second, 'codex'), body, { mode: 0o755 });
      writeFileSync(join(second, 'unlisted'), body, { mode: 0o755 });
      symlinkSync(join(second, 'unlisted'), join(dir, 'agy'));
      for (const name of ['pi', 'qwen', 'opencode']) writeFileSync(join(second, name), body, { mode: 0o755 });
      vi.stubEnv('PATH', [dir, second, dir].join(delimiter));
      expect(await discoverModelClis()).toEqual({ installed: ['codex', 'agy', 'pi', 'qwen', 'opencode'] });
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
