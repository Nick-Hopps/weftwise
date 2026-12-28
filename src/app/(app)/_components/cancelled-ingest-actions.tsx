'use client';

import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Play, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/components/i18n-provider';
import { refreshTasks } from '@/components/shared/global-job-tracker';
import { useApiFetch } from '@/lib/api-fetch';
import { forgetIngestReceipt, ingestRestartConsent, ingestRestartWarning, type IngestRestartWarning, type IngestTask } from '@/lib/ingest-task-list';
import { rememberFirstRead } from '@/lib/ingest-studio';
import { dispatchResearchRunUpdated } from '@/lib/research-run-updated-event';

type Action = 'resume' | 'restart' | 'delete';

export function CancelledIngestActions({ task, onResumed, onRemoved, onClose, onError }: {
  task: IngestTask;
  onResumed: () => void;
  onClose: () => void;
  onRemoved: (id: string) => void;
  onError: (message: string | null) => void;
}) {
  const { t } = useI18n();
  const api = useApiFetch();
  const client = useQueryClient();
  const [confirm, setConfirm] = useState<IngestRestartWarning | 'delete'>();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);

  async function run(action: Action) {
    const { id, subjectId } = task;
    if (busy.current || !subjectId) return;
    busy.current = true;
    setPending(true);
    onError(null);
    const deleting = action === 'delete';
    try {
      const path = '/api/jobs/' + encodeURIComponent(id);
      const response = deleting
        ? await api(path + '?subjectId=' + encodeURIComponent(subjectId), { method: 'DELETE' })
        : await api(path + '/resume', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ subjectId, ...ingestRestartConsent(action === 'restart' && confirm !== 'delete' ? confirm : undefined) }),
          });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        const warning = ingestRestartWarning(body?.error, body?.reason);
        if (!deleting && warning && (action === 'resume' || warning !== confirm)) {
          setConfirm(warning);
          return;
        }
        setConfirm(undefined);
        onError(t(body?.error === 'source-unavailable' ? 'ingest.sourceUnavailable'
          : body?.error === 'in-flight' ? 'ingest.sourceBusy'
          : [404, 409].includes(response.status) ? 'ingest.taskChanged'
          : deleting ? 'ingest.deleteFailed' : 'ingest.resumeFailed'));
        return;
      }
      if (!deleting) {
        client.setQueryData<IngestTask[]>(['ingest-recent', subjectId], rows => rows?.map(row =>
          row.id === id ? {
            ...row,
            cancelled: false,
            queueStatus: 'pending',
            checkpointProgress: action === 'restart' ? null : row.checkpointProgress,
          } : row,
        ));
        onResumed();
        if (body?.researchRun) dispatchResearchRunUpdated(body.researchRun);
        return;
      }
      forgetIngestReceipt(id);
      rememberFirstRead(subjectId, id, null);
      client.setQueryData<IngestTask[]>(['ingest-recent', subjectId], rows => rows?.filter(row => row.id !== id));
      for (const key of ['ingest-task', 'ingest-preview', 'ingest-articles']) {
        client.removeQueries({ queryKey: [key, id] });
      }
      onRemoved(id);
      void refreshTasks(client);
      for (const queryKey of [['sources', subjectId], ['source-detail', subjectId], ['subjects'], ['lint-latest']]) {
        void client.invalidateQueries({ queryKey });
      }
    } catch {
      setConfirm(undefined);
      onError(t(deleting ? 'ingest.deleteFailed' : 'ingest.resumeFailed'));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  if (confirm) {
    const deleting = confirm === 'delete';
    return (
      <div key={confirm} role="group" className="flex max-w-sm flex-wrap justify-end gap-2 rounded-lg border border-border bg-surface p-3">
        <p role="alert" className="w-full text-sm leading-relaxed">
          {t(deleting ? 'ingest.deleteWarning' : confirm)}
        </p>
        <Button autoFocus size="sm" intent="outline" disabled={pending} onClick={() => setConfirm(undefined)}>
          {t('common.cancel')}
        </Button>
        <Button size="sm" intent={deleting ? 'danger' : 'primary'} loading={pending} onClick={() => void run(deleting ? 'delete' : 'restart')}>
          {t(deleting ? 'ingest.confirmDelete' : 'ingest.confirmRestart')}
        </Button>
      </div>
    );
  }
  return (
    <>
      <Button size="sm" loading={pending} onClick={() => void run('resume')}>
        {!pending && <Play size={14} aria-hidden />}
        {t('ingest.resume')}
      </Button>
      <Button size="sm" intent="ghost" className="text-danger hover:bg-danger-bg hover:text-danger"
        disabled={pending} onClick={() => { onError(null); setConfirm('delete'); }}>
        <Trash2 size={14} aria-hidden />
        {t('ingest.deletePermanently')}
      </Button>
      <Button size="sm" intent="outline" onClick={onClose}>{t('ingest.close')}</Button>
    </>
  );
}
