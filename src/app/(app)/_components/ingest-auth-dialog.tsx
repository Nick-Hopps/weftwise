'use client';

import { useOverlayMotion } from '@/components/ui/overlay-portal';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { useMotionPresence, type MotionProps } from '@/hooks/use-motion-presence';
import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  LockKeyhole,
  X,
} from 'lucide-react';
import { apiFetch } from '@/lib/api-fetch';
import {
  buildUrlAuthSubmissionBody,
  type UrlAuthChallenge,
  type UrlAuthSubmissionResult,
} from '@/lib/ingest-auth';
import { useUIStore } from '@/stores/ui-store';
import { useI18n } from '@/components/i18n-provider';
import { Button, buttonVariants } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';

interface AuthDialogProps {
  open: boolean;
  jobId: string;
  subjectId?: string | null;
  challenge: UrlAuthChallenge | null;
  onClose: () => void;
  onChallengeChanged?: () => void;
  onAuthenticated: (result: UrlAuthSubmissionResult) => void;
  /**
   * 自定义提交：给出即不再 POST `/api/jobs/:id/url-auth`，而是把凭据交给调用方
   * （Research 取文阶段用它走 `/api/research-runs/:id/refetch`）。返回值原样传给 onAuthenticated。
   */
  onSubmit?: (credentials: { cookie: string; authorization: string }) => Promise<UrlAuthSubmissionResult>;
}

export function IngestAuthDialog(props: AuthDialogProps) {
  const overlay = useOverlayMotion();
  const open = props.open && !!props.challenge && !overlay?.inert;
  const presence = useMotionPresence(open ? props.challenge : null);
  const challenge = presence.present;
  if (!challenge) return null;
  // 连续切换来源也要分开输入，不依赖中间是否有关闭帧。
  const key = JSON.stringify([props.jobId, props.subjectId, challenge.challengeId, challenge.sourceId, challenge.authOrigin]);
  return <AuthForm key={key} {...props} challenge={challenge} open={open} motion={overlay ?? presence.props} />;
}

function AuthForm({
  open, jobId, subjectId: jobSubjectId, challenge, onClose, onChallengeChanged, onAuthenticated, onSubmit, motion,
}: AuthDialogProps & { challenge: UrlAuthChallenge; motion: MotionProps }) {
  const { t } = useI18n();
  const [cookie, setCookie] = useState('');
  const [authorization, setAuthorization] = useState('');
  const [reveal, setReveal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const focus = useDialogFocus(open, true, submitting ? undefined : onClose);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = open;
    if (!open) {
      setCookie('');
      setAuthorization('');
      setReveal(false);
      setError(null);
    }
    return () => { active.current = false; };
  }, [open]);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!active.current || submitting || (!cookie.trim() && !authorization.trim())) return;
    setSubmitting(true);
    setError(null);
    try {
      if (onSubmit) {
        const result = await onSubmit({ cookie: cookie.trim(), authorization: authorization.trim() });
        if (active.current) onAuthenticated(result);
        return;
      }
      const subjectId = jobSubjectId ?? useUIStore.getState().currentSubjectId;
      const response = await apiFetch(`/api/jobs/${jobId}/url-auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildUrlAuthSubmissionBody({
          subjectId,
          challengeId: challenge.challengeId,
          cookie,
          authorization,
        })),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string; code?: string };
        if (response.status === 409 && body.code === 'URL_AUTH_CHANGED' && onChallengeChanged) {
          if (active.current) onChallengeChanged();
          return;
        }
        throw new Error(body.error || `Authentication failed (${response.status})`);
      }
      const result = await response.json() as UrlAuthSubmissionResult;
      if (active.current) onAuthenticated(result);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : String(submitError));
    } finally {
      setSubmitting(false);
    }
  };

  const titleId = `ingest-auth-title-${jobId}`;
  const secretType = reveal ? 'text' : 'password';

  return (
    <div
      {...motion}
      data-motion="dialog"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
      className="form-dialog-overlay fixed inset-0 z-command flex items-start justify-center bg-overlay/40 pt-[12vh] backdrop-blur-sm"
    >
      <div
        ref={focus}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="form-dialog mx-4 flex w-full max-w-md flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-lg max-lg:max-h-full max-lg:overflow-y-auto max-lg:overscroll-contain"
      >
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
          <div className="flex min-w-0 items-center gap-2">
            <LockKeyhole className="h-4 w-4 shrink-0 text-accent" aria-hidden />
            <h2 id={titleId} className="truncate text-sm font-semibold text-foreground">
              {t('ingest.auth.title')}
            </h2>
          </div>
          <IconButton
            type="button"
            size="sm"
            data-initial-focus
            onClick={onClose}
            disabled={submitting}
            aria-label={t('common.close')}
            data-tip={t('common.close')}
            className="tip tip-l"
          >
            <X />
          </IconButton>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-4">
          <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-subtle px-3 py-2">
            <code className="min-w-0 truncate font-mono text-xs text-foreground">
              {challenge.authOrigin}
            </code>
            <a
              href={challenge.authOrigin}
              target="_blank"
              rel="noreferrer"
              className={cn(buttonVariants({ intent: 'outline', size: 'sm' }), 'shrink-0')}
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              {t('ingest.auth.openPage')}
            </a>
          </div>

          <CredentialField
            id={`ingest-auth-cookie-${jobId}`}
            label={t('ingest.auth.cookie')}
            value={cookie}
            onChange={setCookie}
            type={secretType}
            placeholder={t('ingest.auth.cookiePlaceholder')}
            reveal={reveal}
            onToggleReveal={() => setReveal((value) => !value)}
            disabled={submitting}
          />

          <CredentialField
            id={`ingest-auth-authorization-${jobId}`}
            label={t('ingest.auth.authorization')}
            optional={t('ingest.auth.optional')}
            value={authorization}
            onChange={setAuthorization}
            type={secretType}
            placeholder={t('ingest.auth.authorizationPlaceholder')}
            reveal={reveal}
            onToggleReveal={() => setReveal((value) => !value)}
            disabled={submitting}
          />

          <div className="flex items-center gap-2 text-[11px] text-foreground-tertiary">
            <KeyRound className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{t('ingest.auth.security')}</span>
          </div>

          {error && (
            <p role="alert" className="rounded-md border border-danger-border/40 bg-danger-bg px-3 py-2 text-xs text-danger">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
            <Button type="button" intent="ghost" onClick={onClose} disabled={submitting}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              intent="primary"
              loading={submitting}
              disabled={!cookie.trim() && !authorization.trim()}
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden />
              {t('ingest.auth.submit')}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}

function CredentialField({
  id,
  label,
  optional,
  value,
  onChange,
  type,
  placeholder,
  reveal,
  onToggleReveal,
  disabled,
}: {
  id: string;
  label: string;
  optional?: string;
  value: string;
  onChange: (value: string) => void;
  type: 'text' | 'password';
  placeholder: string;
  reveal: boolean;
  onToggleReveal: () => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const revealLabel = reveal ? t('ingest.auth.hide') : t('ingest.auth.show');
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-foreground-secondary">
        {label}
        {optional && (
          <span className="ml-1 font-normal text-foreground-tertiary">({optional})</span>
        )}
      </label>
      <div className="flex items-center gap-1.5">
        <Input
          id={id}
          type={type}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          disabled={disabled}
          className="font-mono text-xs"
        />
        <IconButton
          type="button"
          intent="outline"
          onClick={onToggleReveal}
          disabled={disabled}
          aria-label={revealLabel}
          data-tip={revealLabel}
          className="tip tip-l shrink-0"
        >
          {reveal ? <EyeOff /> : <Eye />}
        </IconButton>
      </div>
    </div>
  );
}
