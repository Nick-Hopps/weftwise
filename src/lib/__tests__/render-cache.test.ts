import { expect, it } from 'vitest';
import { renderCache } from '../render-cache';

it('按键和值的 UTF-16 长度淘汰，命中会更新最近访问顺序', () => {
  const cache = renderCache<string>(10, 12, html => html.length);
  cache.set('a', '123');
  cache.set('b', '456');
  cache.set('c', '789');
  expect(cache.get('a')).toBe('123');
  cache.set('🔍', 'abcdef');
  expect(cache.get('b')).toBeUndefined();
  expect(cache.get('c')).toBeUndefined();
  expect(cache.get('a')).toBe('123');
  expect(cache.get('🔍')).toBe('abcdef');
});

it('替换时归还原有容量，单条超限不留旧值也不清空其他缓存', () => {
  const cache = renderCache<{ svg: string }>(2, 10, value => value.svg.length);
  cache.set('a', { svg: '1234' });
  cache.set('b', { svg: '5678' });
  cache.set('a', { svg: 'abcd' });
  expect(cache.get('b')?.svg).toBe('5678');
  cache.set('a', { svg: '0123456789' });
  expect(cache.get('a')).toBeUndefined();
  expect(cache.get('b')?.svg).toBe('5678');
  cache.set('c', { svg: 'xxxx' });
  expect(cache.get('b')?.svg).toBe('5678');
});

it('小条目仍受数量上限约束', () => {
  const cache = renderCache<string>(2, 100, html => html.length);
  cache.set('a', 'one');
  cache.set('b', 'two');
  cache.get('a');
  cache.set('c', 'three');
  expect(cache.get('b')).toBeUndefined();
  expect(cache.get('a')).toBe('one');
});
