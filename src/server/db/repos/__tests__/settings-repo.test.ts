import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dir: string;
let prevDb: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'settings-repo-'));
  prevDb = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = join(dir, 'wiki.db');
  vi.resetModules();
});

afterEach(() => {
  process.env.DATABASE_PATH = prevDb;
  rmSync(dir, { recursive: true, force: true });
});

describe('settings-repo agent keys', () => {
  it('returns defaults when no row exists', async () => {
    const repo = await import('../settings-repo');
    expect(repo.getAgentMaxSteps()).toBe(25);
    expect(repo.getAgentMaxTokensPerJob()).toBe(1_200_000);
    expect(repo.getAgentMaxParallelSubAgents()).toBe(3);
    expect(repo.getAgentTaskRouterMode()).toBe('frontmatter-override');
  });

  it('roundtrips numeric keys after set', async () => {
    const repo = await import('../settings-repo');
    repo.setAgentMaxSteps(50);
    repo.setAgentMaxTokensPerJob(1_000_000);
    repo.setAgentMaxParallelSubAgents(5);
    expect(repo.getAgentMaxSteps()).toBe(50);
    expect(repo.getAgentMaxTokensPerJob()).toBe(1_000_000);
    expect(repo.getAgentMaxParallelSubAgents()).toBe(5);
  });

  it('roundtrips enum keys after set', async () => {
    const repo = await import('../settings-repo');
    repo.setAgentTaskRouterMode('task-router-only');
    expect(repo.getAgentTaskRouterMode()).toBe('task-router-only');
  });

  it('rejects out-of-range numeric values', async () => {
    const repo = await import('../settings-repo');
    expect(() => repo.setAgentMaxSteps(0)).toThrow();
    expect(() => repo.setAgentMaxSteps(201)).toThrow();
    expect(() => repo.setAgentMaxTokensPerJob(1_000)).toThrow();
    expect(() => repo.setAgentMaxParallelSubAgents(11)).toThrow();
  });

  it('rejects unknown enum values', async () => {
    const repo = await import('../settings-repo');
    // @ts-expect-error testing runtime guard
    expect(() => repo.setAgentTaskRouterMode('bogus')).toThrow();
  });
});

describe('settings-repo web search keys', () => {
  it('returns defaults when no row exists', async () => {
    const repo = await import('../settings-repo');
    expect(repo.getWebSearchProvider()).toBe('tavily');
    expect(repo.getWebSearchApiKey()).toBe('');
    expect(repo.getWebSearchMaxResults()).toBe(5);
    expect(repo.getWebSearchConfig()).toEqual({ provider: 'tavily', apiKey: '', maxResults: 5 });
  });

  it('roundtrips after set', async () => {
    const repo = await import('../settings-repo');
    repo.setWebSearchProvider('tavily');
    repo.setWebSearchApiKey('  tvly-abc123  ');
    repo.setWebSearchMaxResults(8);
    expect(repo.getWebSearchApiKey()).toBe('tvly-abc123'); // trimmed
    expect(repo.getWebSearchMaxResults()).toBe(8);
    expect(repo.getWebSearchConfig()).toEqual({ provider: 'tavily', apiKey: 'tvly-abc123', maxResults: 8 });
  });

  it('allows empty apiKey (means not configured)', async () => {
    const repo = await import('../settings-repo');
    expect(() => repo.setWebSearchApiKey('')).not.toThrow();
    expect(repo.getWebSearchApiKey()).toBe('');
  });

  it('rejects out-of-range maxResults and bad provider', async () => {
    const repo = await import('../settings-repo');
    expect(() => repo.setWebSearchMaxResults(0)).toThrow();
    expect(() => repo.setWebSearchMaxResults(11)).toThrow();
    // @ts-expect-error testing runtime guard
    expect(() => repo.setWebSearchProvider('bing')).toThrow();
  });
});

describe('ingestConcurrency', () => {
  it('缺省时返回默认值 2', async () => {
    const repo = await import('../settings-repo');
    expect(repo.getIngestConcurrency()).toBe(2);
  });

  it('set 后 get 读到新值', async () => {
    const repo = await import('../settings-repo');
    repo.setIngestConcurrency(4);
    expect(repo.getIngestConcurrency()).toBe(4);
  });

  it('越界值被 zod 拒绝', async () => {
    const repo = await import('../settings-repo');
    expect(() => repo.setIngestConcurrency(0)).toThrow();
    expect(() => repo.setIngestConcurrency(5)).toThrow();
    expect(() => repo.setIngestConcurrency(2.5)).toThrow();
  });
});

describe('bodyFontSize', () => {
  it('缺省时返回当前正文默认字号 18', async () => {
    const repo = await import('../settings-repo');
    expect(repo.getBodyFontSize()).toBe(18);
  });

  it('set 后 get 读到新值', async () => {
    const repo = await import('../settings-repo');
    repo.setBodyFontSize(20);
    expect(repo.getBodyFontSize()).toBe(20);
  });

  it('拒绝越界值与非整数', async () => {
    const repo = await import('../settings-repo');
    expect(() => repo.setBodyFontSize(13)).toThrow();
    expect(() => repo.setBodyFontSize(23)).toThrow();
    expect(() => repo.setBodyFontSize(16.5)).toThrow();
  });

  it('历史脏值回退到默认字号', async () => {
    const repo = await import('../settings-repo');
    const { getDb } = await import('../../client');
    const { appSettings } = await import('../../schema');
    getDb().insert(appSettings).values({
      key: 'bodyFontSize',
      value: '99',
      updatedAt: new Date().toISOString(),
    }).run();

    expect(repo.getBodyFontSize()).toBe(18);
  });
});

it('正文字体只允许预设字体族，遇到旧脏值回退宋体', async () => {
  const repo = await import('../settings-repo');
  const { getDb } = await import('../../client');
  const { appSettings } = await import('../../schema');
  getDb().insert(appSettings).values({ key: 'readingFont', value: 'junk', updatedAt: new Date().toISOString() }).run();
  expect(repo.getReadingFont()).toBe('serif');
  expect(() => repo.setReadingFont('inherit' as never)).toThrow();
  for (const font of ['sans', 'wenkai', 'serif'] as const) {
    repo.setReadingFont(font);
    expect(repo.getReadingFont()).toBe(font);
  }
});

it('排版偏好逐键校验，无效历史值回落，不回写其它键', async () => {
  const repo = await import('../settings-repo');
  const { getRawDb } = await import('../../client');
  repo.setReadingWidth(600);
  repo.setReadingLineHeight(1.6);
  expect(repo.getReadingWidth()).toBe(600);
  expect(repo.getReadingLineHeight()).toBe(1.6);
  expect(() => repo.setReadingWidth(630)).toThrow();
  expect(() => repo.setReadingLineHeight(1.75)).toThrow();
  getRawDb().exec("UPDATE app_settings SET value = 'oops' WHERE key = 'readingWidth'");
  expect(repo.getReadingWidth()).toBe(740);
  expect(repo.getReadingLineHeight()).toBe(1.6);
  getRawDb().exec("UPDATE app_settings SET value = '4' WHERE key = 'readingLineHeight'");
  expect(repo.getReadingLineHeight()).toBe(1.9);
});
