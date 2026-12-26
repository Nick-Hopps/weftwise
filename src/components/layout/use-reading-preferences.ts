'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppSettingsPatch, ReadingPreferences, WorkspaceSettings } from '@/lib/contracts';

export type WriteSettings = (patch: AppSettingsPatch) => Promise<WorkspaceSettings>;
type Patch = Partial<ReadingPreferences>;
type Status = 'idle' | 'pending' | 'error' | 'saved';

/** 预览按最后一次输入渲染。提交中继续编辑时，只从暂存区移除已确认且未再次改动的字段。 */
export function useReadingPreferences(open: boolean, write: WriteSettings) {
  const [changes, setChanges] = useState<Patch>({});
  const [status, setStatus] = useState<Status>('idle');
  const edits = useRef<Patch>({});
  const busy = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = useCallback(
    async function commit() {
      clearTimeout(timer.current);
      if (busy.current || !Object.keys(edits.current).length) return;
      const sent = edits.current;
      busy.current = true;
      setStatus('pending');
      try {
        await write(sent);
        const next = { ...edits.current };
        for (const k of Object.keys(sent) as (keyof Patch)[]) if (sent[k] === next[k]) delete next[k];
        edits.current = next;
        setChanges(next);
      } catch {
        clearTimeout(timer.current);
        setStatus('error');
        return;
      } finally {
        busy.current = false;
      }
      if (Object.keys(edits.current).length) void commit();
      else setStatus('saved');
    },
    [write],
  );
  const change = (patch: Patch) => {
    edits.current = { ...edits.current, ...patch };
    setChanges(edits.current);
    setStatus('pending');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 260);
  };
  useEffect(() => {
    if (!open && timer.current && Object.keys(edits.current).length && status === 'pending') void flush();
  }, [open, flush, status]);
  useEffect(() => {
    const hide = () => {
      if (status === 'pending') void flush();
    };
    window.addEventListener('pagehide', hide);
    return () => window.removeEventListener('pagehide', hide);
  }, [flush, status]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    changes,
    status,
    change,
    retry: flush,
    discard: () => {
      if (!busy.current) {
        clearTimeout(timer.current);
        edits.current = {};
        setChanges({});
        setStatus('idle');
      }
    },
  };
}
export type ReadingControl = ReturnType<typeof useReadingPreferences>;
