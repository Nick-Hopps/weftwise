/**
 * 学习路线清单文件：`vault/.llm-wiki/reading-path/<subject-slug>/order.json`。
 *
 * 文件即真实源（git 受控，经 Saga 与 index.md 同一次提交）。读取容错：缺失或损坏
 * 一律视为空清单，渲染侧退回按标题排序，绝不因清单问题让页面列表出错。
 */
import { existsSync, readFileSync } from 'node:fs';
import type { ChangesetEntry } from '@/lib/contracts';
import { vaultPath } from '@/server/config/env';

export const READING_PATH_VERSION = 1;

export function readingPathRelPath(subjectSlug: string): string {
  return `.llm-wiki/reading-path/${subjectSlug}/order.json`;
}

/** 解析清单文件内容；任何异常形态返回空清单 */
export function parseReadingPathFile(raw: string | null): string[] {
  if (raw === null) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!data || typeof data !== 'object') return [];
  const { version, order } = data as { version?: unknown; order?: unknown };
  if (version !== READING_PATH_VERSION || !Array.isArray(order)) return [];
  return order.filter((slug): slug is string => typeof slug === 'string');
}

export function readReadingPath(subjectSlug: string): { order: string[]; exists: boolean } {
  const file = vaultPath(readingPathRelPath(subjectSlug));
  if (!existsSync(file)) return { order: [], exists: false };
  let raw: string | null = null;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    raw = null;
  }
  return { order: parseReadingPathFile(raw), exists: true };
}

export function buildReadingPathEntry(
  subjectSlug: string,
  order: readonly string[],
  exists: boolean,
  now: string = new Date().toISOString(),
): ChangesetEntry {
  const content = `${JSON.stringify({ version: READING_PATH_VERSION, order, updatedAt: now }, null, 2)}\n`;
  return {
    action: exists ? 'update' : 'create',
    path: readingPathRelPath(subjectSlug),
    content,
    auxiliary: true,
    auxiliaryKind: 'reading-path',
  };
}
