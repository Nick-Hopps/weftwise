import { describe, expect, it } from 'vitest';
import {
  briefStorageKey,
  clearPendingTopic,
  clearStoredBrief,
  readPendingTopic,
  readStoredBrief,
  readStoredBriefStates,
  writePendingTopic,
  writeStoredBrief,
  type BriefStorage,
} from '../research-brief-storage';

function memoryStorage(): BriefStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
  };
}

describe('research-brief-storage', () => {
  it('key 按 subject + finding / topic 区分；topic 大小写与空白归一', () => {
    expect(briefStorageKey('s1', { kind: 'finding', findingId: 'f'.repeat(64) }))
      .toBe(`research-brief:s1:finding:${'f'.repeat(64)}`);
    expect(briefStorageKey('s1', { kind: 'topic', topic: '  Rust Async ' }))
      .toBe(briefStorageKey('s1', { kind: 'topic', topic: 'rust async' }));
    expect(briefStorageKey('s1', { kind: 'topic', topic: 'a' }))
      .not.toBe(briefStorageKey('s2', { kind: 'topic', topic: 'a' }));
  });

  it('写入后可读回；损坏或缺失返回 null；clear 后为 null', () => {
    const storage = memoryStorage();
    const ref = { kind: 'finding' as const, findingId: 'a'.repeat(64) };
    expect(readStoredBrief('s1', ref, storage)).toBeNull();
    writeStoredBrief('s1', ref, { brief: '简报', generatedAt: '2026-09-07T00:00:00.000Z' }, storage);
    expect(readStoredBrief('s1', ref, storage)).toEqual({ brief: '简报', generatedAt: '2026-09-07T00:00:00.000Z' });
    storage.map.set(briefStorageKey('s1', ref), '{not json');
    expect(readStoredBrief('s1', ref, storage)).toBeNull();
    writeStoredBrief('s1', ref, { brief: 'x', generatedAt: 'now' }, storage);
    clearStoredBrief('s1', ref, storage);
    expect(readStoredBrief('s1', ref, storage)).toBeNull();
  });

  it('storage 抛错（隐私模式等）时读写静默失败', () => {
    const throwing: BriefStorage = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
      removeItem: () => { throw new Error('blocked'); },
    };
    const ref = { kind: 'topic' as const, topic: 'x' };
    expect(readStoredBrief('s1', ref, throwing)).toBeNull();
    expect(() => writeStoredBrief('s1', ref, { brief: 'x', generatedAt: 'now' }, throwing)).not.toThrow();
    expect(() => clearStoredBrief('s1', ref, throwing)).not.toThrow();
  });

  it('readStoredBriefStates：按 finding 批量读出 ready / failed，缺失的不出现', () => {
    const storage = memoryStorage();
    const a = 'a'.repeat(64);
    const b = 'b'.repeat(64);
    const c = 'c'.repeat(64);
    writeStoredBrief('s1', { kind: 'finding', findingId: a }, { brief: '简报', generatedAt: 'now' }, storage);
    writeStoredBrief('s1', { kind: 'finding', findingId: b }, { brief: '', generatedAt: 'now', failed: true }, storage);
    expect(readStoredBriefStates('s1', [a, b, c], storage)).toEqual({ [a]: 'ready', [b]: 'failed' });
  });

  it('最近未提交的主题：按 subject 各存一份，写入后读回，clear 后为 null；空白主题不写', () => {
    const storage = memoryStorage();
    expect(readPendingTopic('s1', storage)).toBeNull();
    writePendingTopic('s1', '  Rust 异步运行时 ', storage);
    writePendingTopic('s2', '另一个主题', storage);
    expect(readPendingTopic('s1', storage)).toBe('Rust 异步运行时');
    expect(readPendingTopic('s2', storage)).toBe('另一个主题');
    writePendingTopic('s1', '   ', storage);
    expect(readPendingTopic('s1', storage)).toBe('Rust 异步运行时');
    clearPendingTopic('s1', storage);
    expect(readPendingTopic('s1', storage)).toBeNull();
    expect(readPendingTopic('s2', storage)).toBe('另一个主题');
    expect(readPendingTopic('s1', null)).toBeNull();
  });
});
