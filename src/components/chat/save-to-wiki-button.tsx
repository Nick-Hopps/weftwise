'use client';
import { useState, useEffect } from 'react';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { useMotionPresence } from '@/hooks/use-motion-presence';
import { Bookmark, Check } from 'lucide-react';
import { apiFetch } from '@/lib/api-fetch';
import { useCurrentSubject } from '@/hooks/use-current-subject';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { isImeComposing } from '@/lib/keyboard';
import { dispatchJobStarted } from '@/lib/job-started-event';
import type { Citation } from './message-list';
import type { WebCitation } from '@/lib/contracts';
import { useI18n } from '@/components/i18n-provider';

interface SaveToWikiButtonProps {
  answer: string | null;
  citations: Citation[];
  webCitations?: WebCitation[];
  disabled?: boolean;
}

export function SaveToWikiButton({
  answer,
  citations,
  webCitations = [],
  disabled = false,
}: SaveToWikiButtonProps) {
  const { t } = useI18n();
  const [isOpen, setIsOpen] = useState(false);
  const menu = useMotionPresence(isOpen);
  const [title, setTitle] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [savedJobId, setSavedJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const panelRef = useDialogFocus(isOpen, false);
  const { id: subjectId } = useCurrentSubject();

  useEffect(() => {
    setIsOpen(false);
    setTitle('');
    setSavedJobId(null);
    setError(null);
  }, [answer]);

  const handleSave = async () => {
    if (!title.trim() || !answer) return;
    if (!subjectId) {
      setError(t('chat.save.subjectLoading'));
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const response = await apiFetch('/api/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          saveAsPage: true,
          pageTitle: title.trim(),
          answer,
          citations,
          webCitations,
          subjectId,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `HTTP ${response.status}`);
      }
      const data = (await response.json()) as { jobId?: string };
      if (data.jobId) {
        setSavedJobId(data.jobId);
        setIsOpen(false);
        dispatchJobStarted({
          jobId: data.jobId,
          type: 'save-to-wiki',
          label: title.trim(),
          queueStatus: 'pending',
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('chat.save.failed'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === 'Enter') handleSave();
  };

  if (savedJobId) {
    return (
      <IconButton
        size="sm"
        aria-label={t('chat.save.savingLabel')}
        data-tip={`Saving… ${savedJobId.slice(0, 8)}`}
        className="tip tip-br text-success"
        disabled
      >
        <Check />
      </IconButton>
    );
  }

  return (
    <div className="relative">
      <IconButton
        size="sm"
        aria-label={t('chat.save.label')}
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        data-tip={t('chat.save.tip')}
        className="tip tip-br"
        disabled={disabled || !answer}
        onClick={() => setIsOpen((current) => !current)}
      >
        <Bookmark />
      </IconButton>

      {menu.present && (
        <>
          {isOpen && <button
            type="button"
            aria-label={t('chat.save.close')}
            tabIndex={-1}
            className="fixed inset-0 z-overlay cursor-default"
            onClick={() => setIsOpen(false)}
          />}
          <div
            {...menu.props}
            ref={panelRef}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || isImeComposing(event)) return;
              event.preventDefault();
              setIsOpen(false);
            }}
            data-motion="popover"
            role="dialog"
            aria-label={t('chat.save.label')}
            className="absolute right-0 top-full z-command mt-2 flex w-72 flex-col gap-2 rounded-md border border-border bg-surface p-3 shadow-md"
          >
            <p className="text-xs font-medium text-foreground-secondary">{t('chat.save.title')}</p>
            <Input
              data-initial-focus
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={t('chat.save.placeholder')}
            />
            {error && <p className="text-xs text-danger">{error}</p>}
            <div className="flex gap-2">
              <Button
                intent="primary"
                size="sm"
                onClick={handleSave}
                disabled={isLoading || !title.trim()}
                className="flex-1"
              >
                {isLoading ? t('chat.save.saving') : t('common.save')}
              </Button>
              <Button intent="outline" size="sm" onClick={() => setIsOpen(false)}>
                {t('common.cancel')}
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
