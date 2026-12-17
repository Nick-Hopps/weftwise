'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Ban, KeyRound, RotateCcw } from 'lucide-react';
import { useI18n } from '@/components/i18n-provider';
import { Button } from '@/components/ui/button';
import { OverlayPortal } from '@/components/ui/overlay-portal';
import { refreshTasks } from '@/components/shared/global-job-tracker';
import { taskTitle } from '@/components/shared/task-status';
import {
  initialUrlAuthRecoveryState,
  selectUrlAuthRecovery,
  finishUrlAuthRecovery,
} from '@/components/shared/url-auth-recovery-state';
import { requestTrackedJobCancel } from '@/components/shared/jobs-panel-state';
import { IngestAuthDialog } from '@/app/(app)/_components/ingest-auth-dialog';
import { useApiFetch } from '@/lib/api-fetch';
import { dispatchJobStarted } from '@/lib/job-started-event';
import { dispatchResearchRunUpdated } from '@/lib/research-run-updated-event';
import type { ResearchRunView, TaskSummary } from '@/lib/contracts';
import type { UrlAuthChallenge } from '@/lib/ingest-auth';
import { isImeComposing } from '@/lib/keyboard';

type Action = 'cancel' | 'retry';

export function TaskActions({ task, challenge, onChallengeChanged }: {
  task: TaskSummary;
  challenge: UrlAuthChallenge | null;
  onChallengeChanged?: () => void;
}) {
  const { t } = useI18n();
  const api = useApiFetch();
  const client = useQueryClient();
  const [confirm, setConfirm] = useState<Action>();
  const [auth, setAuth] = useState(initialUrlAuthRecoveryState);
  const signIn =
    auth.selected?.jobId === task.id && auth.selected.challenge.challengeId === challenge?.challengeId;
  const closeAuth = () => {
    if (challenge) setAuth((prev) => finishUrlAuthRecovery(prev, challenge.challengeId));
  };
  const back = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const last = useRef<Action>(undefined);
  const recoverable = task.status === 'failed' && task.type === 'ingest';
  const canCancel = task.status === 'pending' || task.status === 'running' || recoverable;
  function resumed(jobId: string, run?: ResearchRunView) {
    dispatchJobStarted({ jobId, type: 'ingest', label: taskTitle(task, t), queueStatus: 'pending' });
    if (run) dispatchResearchRunUpdated(run);
  }
  const action = useMutation({
    mutationFn: async (op: Action) => {
      if (op === 'cancel') {
        await requestTrackedJobCancel(task.id, api);
        return;
      }
      const res = await api('/api/jobs/' + encodeURIComponent(task.id) + '/retry', { method: 'POST' });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw Error(typeof body?.error === 'string' ? body.error : t('tasks.actionFailed'));
      resumed(task.id, body?.researchRun);
    },
    onSuccess: async (_, op) => {
      if (op === 'cancel') await refreshTasks(client);
      setConfirm(undefined);
    },
    onError: () => refreshTasks(client),
  });
  // 首次确认时焦点放在返回，避免按住 Enter 连续触发实际写入。
  useLayoutEffect(() => {
    if (confirm) back.current?.focus();
    else if (last.current) trigger.current?.focus();
    last.current = confirm;
  }, [confirm]);
  function choose(next: Action | undefined) {
    if (action.isPending) return;
    action.reset();
    setConfirm(next);
  }
  if (!canCancel) return null;
  if (confirm)
    return (
      <div
        className="w-full space-y-3 rounded-lg border border-border bg-canvas p-4 text-sm"
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.repeat || isImeComposing(event)) return;
          event.preventDefault();
          choose(undefined);
        }}
      >
        <p>{t(confirm === 'cancel' ? 'tasks.confirmCancelText' : 'tasks.confirmRetryText')}</p>
        {action.isError && (
          <p role="alert" className="text-danger">
            {action.error.message || t('tasks.actionFailed')}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            intent={confirm === 'cancel' ? 'danger' : 'primary'}
            loading={action.isPending}
            onClick={() => action.mutate(confirm)}
          >
            {t(confirm === 'cancel' ? 'tasks.cancelConfirm' : 'tasks.retryConfirm')}
          </Button>
          <Button
            size="sm"
            intent="ghost"
            ref={back}
            disabled={action.isPending}
            onClick={() => choose(undefined)}
          >
            {t('common.cancel')}
          </Button>
        </div>
      </div>
    );
  return (
    <>
      {recoverable && !task.requiresAuth && (
        <Button size="sm" ref={last.current === 'retry' ? trigger : undefined} onClick={() => choose('retry')}>
          <RotateCcw size={14} aria-hidden />
          {t('tasks.retry')}
        </Button>
      )}
      {recoverable && task.requiresAuth && challenge && task.subjectId && (
        <>
          <Button
            size="sm"
            onClick={() =>
              setAuth((prev) =>
                selectUrlAuthRecovery(prev, {
                  jobId: task.id,
                  subjectId: task.subjectId,
                  label: taskTitle(task, t),
                  challenge,
                }),
              )
            }
          >
            <KeyRound size={14} aria-hidden />
            {t('tasks.signInGo')}
          </Button>
          <OverlayPortal>
            {signIn && (
              <IngestAuthDialog
                open
                jobId={task.id}
                subjectId={task.subjectId}
                challenge={challenge}
                onClose={closeAuth}
                onChallengeChanged={onChallengeChanged && (() => {
                  closeAuth();
                  onChallengeChanged();
                })}
                onAuthenticated={(result) => {
                  closeAuth();
                  resumed(result.jobId, result.researchRun);
                }}
              />
            )}
          </OverlayPortal>
        </>
      )}
      <Button
        size="sm"
        intent="outline"
        ref={last.current === 'cancel' ? trigger : undefined}
        onClick={() => choose('cancel')}
      >
        <Ban size={14} aria-hidden />
        {t('tasks.cancel')}
      </Button>
    </>
  );
}
