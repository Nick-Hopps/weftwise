'use client';

import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { useQuery } from '@tanstack/react-query';
import { useApiFetch } from '@/lib/api-fetch';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { cn } from '@/lib/cn';
import { useI18n } from '@/components/i18n-provider';

type DiffLine = { text: string; kind: 'file' | 'add' | 'remove' | 'range' | 'context' };
type FileChanges = { path: string; lines: DiffLine[] };

/** 仅用于展示。Git 默认会把中文文件名按 UTF-8 字节转为八进制。 */
function displayPath(header: string) {
  const path = header.slice(4).split('\t')[0];
  if (/^[ab]\//.test(path)) return path.slice(2);
  if (!/^"[ab]\/.*"$/.test(path)) return '';
  return path.slice(3, -1).replace(/(?:\\[0-7]{3})+|\\["\\]/g, (part) => {
    if (part.length === 2) return part[1];
    try {
      const bytes = part
        .split('\\')
        .slice(1)
        .map((octal) => parseInt(octal, 8));
      return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
    } catch {
      return part;
    }
  });
}

/** 只在 hunk 内解释正负号。摘要按文件分组，全文保留 Git 原始顺序和转义。 */
function readLines(diff: string) {
  let inChunk = false;
  let added = 0;
  let removed = 0;
  let file: FileChanges = { path: '', lines: [] };
  const files = [file];
  const lines: DiffLine[] = [];
  for (const text of diff.split('\n')) {
    const line: DiffLine = { text, kind: 'context' };
    lines.push(line);
    if (text.startsWith('diff --git ')) {
      inChunk = false;
      file = { path: '', lines: [] };
      files.push(file);
      line.kind = 'file';
    } else if (text.startsWith('@@ ')) {
      inChunk = true;
      line.kind = 'range';
    } else if (!inChunk) {
      line.kind = 'file';
      if (text.startsWith('--- ') || text.startsWith('+++ ')) {
        file.path = displayPath(text) || file.path;
      } else if (/^(Binary files |rename (from|to) |(old|new) mode )/.test(text)) {
        file.lines.push(line);
      }
    } else if (text.startsWith('+')) {
      added++;
      line.kind = 'add';
      file.lines.push(line);
    } else if (text.startsWith('-')) {
      removed++;
      line.kind = 'remove';
      file.lines.push(line);
    }
  }

  const rank = (file: FileChanges) =>
    file.path.startsWith('wiki/') ? 0 : file.path.startsWith('raw/') ? 1 : 2;
  const changes = files
    .sort((a, b) => rank(a) - rank(b))
    .flatMap(({ path, lines }): DiffLine[] => (path ? [{ text: path, kind: 'file' }, ...lines] : lines));
  return { added, removed, changes, lines };
}

export function OperationDiff({ operationId }: { operationId: string }) {
  const { t } = useI18n();
  const apiFetch = useApiFetch();
  const { id: subjectId } = useCurrentSubject();
  const [full, setFull] = useState(false);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['history-diff', subjectId, operationId],
    queryFn: async ({ signal }) => {
      const res = await apiFetch(`/api/history/${operationId}/diff`, { signal });
      if (!res.ok) throw new Error('History ' + res.status);
      return (await res.json()) as { diff: string };
    },
    enabled: !!subjectId,
    staleTime: 60000,
  });
  const diff = data?.diff ?? '';
  const { added, removed, changes, lines } = useMemo(() => readLines(diff), [diff]);
  if (isLoading) return <div className="h-24 animate-pulse rounded bg-subtle" />;
  if (isError)
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-danger">
        {t('history.diffFailed')}
        <Button size="sm" intent="outline" onClick={() => void refetch()}>
          {t('common.retry')}
        </Button>
      </div>
    );
  if (!diff.trim()) return <p className="text-xs italic text-foreground-tertiary">{t('history.noDiff')}</p>;
  const summarized = added + removed > 0;
  return (
    <div className="space-y-2">
      {summarized && (
        <div className="flex flex-wrap items-center gap-3 font-mono text-xs">
          <span className="text-success">+{added}</span>
          <span className="text-danger">−{removed}</span>
          <Button
            intent="ghost"
            size="sm"
            className="ml-auto font-sans"
            onClick={() => setFull((value) => !value)}
          >
            {t(full ? 'history.showChanges' : 'history.showFull')}
          </Button>
        </div>
      )}
      <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border border-border bg-canvas py-2 font-mono text-[13px] leading-6 [overflow-wrap:anywhere]">
        {(summarized && !full ? changes : lines).map((line, i) => (
          <span
            key={i}
            className={cn(
              'block min-h-6 px-3',
              line.kind === 'add' && 'bg-success-bg text-success',
              line.kind === 'remove' && 'bg-danger-bg text-danger',
              line.kind === 'range' && 'text-accent-strong',
              line.kind === 'file' && 'bg-subtle py-1.5 text-xs font-semibold text-foreground-secondary',
            )}
          >
            {line.text || ' '}
          </span>
        ))}
      </pre>
    </div>
  );
}
