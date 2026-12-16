// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { continueReading, rememberSearch, takeSearch, resumeHref, resumeLocation } from '../reading-navigation';
import type { ReadingRecord } from '../contracts';
const entry: ReadingRecord = {
  slug: 'deep/note',
  revision: 'rev',
  locationVersion: 'v',
  location: { ratio: 0.37, headingId: 'note', block: null },
  furthest: 76,
  hasUpdate: false,
  updatedAt: '2026-12-16T01:00:00Z',
};

it('只从真实的未读完记录中选最近三篇，按服务端时间排序且不改动输入', () => {
  const entries = [
    entry,
    ...[1, 3, 2, 5, 4].map((n) => ({
      ...entry,
      slug: String(n),
      updatedAt: '2026-12-16T0' + n + ':00:00Z',
      furthest: n === 5 ? 100 : 35,
      hasUpdate: n === 5,
    })),
  ];
  expect(continueReading(entries).map((p) => p.slug)).toEqual(['4', '3', '2']);
  expect(entries[0]).toBe(entry);
  expect(continueReading([])).toEqual([]);
});

it('侧栏与继续阅读明确请求续读，普通访问与已读更新从头开始', () => {
  expect(resumeHref('deep/note', 'talk')).toBe('/wiki/deep/note?s=talk&resume=1');
  expect(resumeLocation(true, entry)).toEqual(entry.location);
  expect(resumeLocation(false, entry)).toBeNull();
  expect(resumeLocation(true, { ...entry, furthest: 100, hasUpdate: true })).toBeNull();
  expect(resumeLocation(true, null)).toBeNull();
});

it('搜索定位只消费一次，限定目标主题与页面，失效不污染以后普通访问', () => {
  vi.useFakeTimers();
  try {
    rememberSearch('a', 'page', 'new approach', '... <mark>new</mark> <mark>approach</mark> ...');
    expect(takeSearch('b', 'page')).toBeNull();
    expect(takeSearch('a', 'else')).toBeNull();
    expect(takeSearch('a', 'page')).toEqual(['new approach', 'new', 'approach']);
    expect(takeSearch('a', 'page')).toBeNull();
    rememberSearch('a', 'page', 'hello', '');
    vi.advanceTimersByTime(30_000);
    expect(takeSearch('a', 'page')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('独立标签只向相同目标转交一次定位词，地址不包含原词，也不写持久存储', async () => {
  const { openSearchTab, receiveSearchTab } = await import('../reading-navigation');
  const registry = new Map<string, Set<Channel>>();
  class Channel {
    onmessage?: (ev: MessageEvent) => void;
    constructor(public key: string) {
      if (!registry.has(key)) registry.set(key, new Set());
      registry.get(key)!.add(this);
    }
    postMessage(data: unknown) {
      registry.get(this.key)?.forEach((c) => {
        if (c !== this) c.onmessage?.(new MessageEvent('message', { data }));
      });
    }
    close() {
      registry.get(this.key)?.delete(this);
    }
  }
  vi.stubGlobal('BroadcastChannel', Channel);
  const win = vi.spyOn(window, 'open').mockReturnValue(null);
  try {
    openSearchTab('/wiki/chapter?s=a', 'one', 'chapter', 'private words', '<mark>words</mark>');
    const url = String(win.mock.calls[0][0]);
    expect(url).toMatch(/^\/wiki\/chapter\?s=a#search-/);
    expect(url).not.toContain('private');
    history.replaceState({}, '', url);
    const got = vi.fn();
    const disconnect = receiveSearchTab('one', 'chapter', got);
    expect(got).toHaveBeenCalledWith(['private words', 'words']);
    expect(location.hash).toBe('');
    expect([...registry.values()].every((c) => c.size === 0)).toBe(true);
    disconnect?.();
  } finally {
    vi.unstubAllGlobals();
    win.mockRestore();
  }
});
