'use client';

import { useState } from 'react';
import { AlertTriangle, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { useOverlayMotion } from '@/components/ui/overlay-portal';
import { useDialogFocus } from '@/hooks/use-dialog-focus';
import { useI18n } from '@/components/i18n-provider';
import { cn } from '@/lib/cn';
import {
  MAX_SUBJECT_SLUG_LENGTH,
  SUBJECT_SLUG_RE,
  normalizeSubjectSlug,
  sanitizeSubjectSlugInput,
} from '@/lib/slug';
import type { MessageKey } from '@/lib/i18n/messages';

/** 根据文件名（去扩展名）推导不冲突的建议 slug；无法推导 ASCII slug 时返回空串。 */
export function suggestSubjectSlug(filename: string, existingSlugs: readonly string[]): string {
  const base = normalizeSubjectSlug(filename.replace(/\.[^.]+$/, ''));
  if (!base) return '';
  const taken = new Set(existingSlugs);
  if (!taken.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const tail = '-' + suffix;
    const head = base.slice(0, MAX_SUBJECT_SLUG_LENGTH - tail.length).replace(/-+$/, '');
    const candidate = head + tail;
    if (!taken.has(candidate)) return candidate;
  }
}

export type ImportSlugIssue = 'required' | 'invalid' | 'too-long' | 'taken';

const ISSUE_KEY: Record<ImportSlugIssue, MessageKey> = {
  required: 'subjects.importSlugRequired',
  invalid: 'subjects.importSlugInvalid',
  'too-long': 'subjects.importSlugTooLong',
  taken: 'subjects.importSlugTaken',
};

export function validateImportSlug(
  value: string,
  existingSlugs: readonly string[],
): { ok: true; slug: string } | { ok: false; issue: ImportSlugIssue; slug: string } {
  const slug = normalizeSubjectSlug(value);
  if (!value.trim() || !slug) return { ok: false, issue: 'required', slug };
  if (slug.length > MAX_SUBJECT_SLUG_LENGTH) return { ok: false, issue: 'too-long', slug };
  if (!SUBJECT_SLUG_RE.test(slug)) return { ok: false, issue: 'invalid', slug };
  if (existingSlugs.includes(slug)) return { ok: false, issue: 'taken', slug };
  return { ok: true, slug };
}

export function ImportConflictDialog({
  file,
  existingSlugs,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  file: File;
  existingSlugs: readonly string[];
  pending: boolean;
  error: string | null;
  onConfirm: (slug: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const motion = useOverlayMotion();
  const ref = useDialogFocus(!motion?.inert, true, onClose);
  const [value, setValue] = useState(() => suggestSubjectSlug(file.name, existingSlugs));
  const result = validateImportSlug(value, existingSlugs);

  return (
    <div
      {...motion}
      data-motion="dialog"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="fixed inset-0 z-command flex items-center justify-center bg-overlay/40 backdrop-blur-sm"
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-conflict-title"
        className="form-dialog mx-3 flex max-h-[92dvh] w-full max-w-md flex-col gap-4 overflow-y-auto overscroll-contain rounded-2xl border border-border bg-surface p-5 shadow-lg max-lg:py-2"
      >
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden />
          <div className="min-w-0 flex-1">
            <h2 id="import-conflict-title" className="text-base font-semibold">
              {t('subjects.importConflictTitle')}
            </h2>
            <p className="mt-1 text-sm text-foreground-secondary [overflow-wrap:anywhere]">
              {t('subjects.importConflict')}
            </p>
            <p
              className="mt-1.5 truncate font-mono text-xs text-foreground-tertiary"
              title={file.name}
            >
              {file.name}
            </p>
          </div>
          <IconButton size="sm" aria-label={t('common.close')} onClick={onClose} disabled={pending}>
            <X />
          </IconButton>
        </div>
        <div>
          <label
            htmlFor="import-conflict-slug"
            className="mb-1.5 block text-xs font-medium text-foreground-secondary"
          >
            {t('subjects.dialog.slug')}
          </label>
          <Input
            id="import-conflict-slug"
            data-initial-focus=""
            value={value}
            disabled={pending}
            onChange={(event) => setValue(sanitizeSubjectSlugInput(event.target.value))}
            placeholder="frontend-architecture"
            className="font-mono text-sm"
            aria-invalid={!result.ok}
            aria-describedby="import-conflict-slug-hint"
          />
          <p
            id="import-conflict-slug-hint"
            className={cn('mt-1.5 text-xs', result.ok ? 'text-foreground-tertiary' : 'text-danger')}
          >
            {result.ok
              ? t('subjects.importSlugHint', { example: `[[${result.slug}:page]]` })
              : t(ISSUE_KEY[result.issue], { max: MAX_SUBJECT_SLUG_LENGTH })}
          </p>
        </div>
        {error && (
          <p
            role="alert"
            className="whitespace-pre-wrap break-words rounded-lg border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger"
          >
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button intent="ghost" type="button" onClick={onClose} disabled={pending}>
            {t('common.cancel')}
          </Button>
          <Button
            intent="primary"
            type="button"
            loading={pending}
            disabled={!result.ok}
            onClick={() => {
              if (result.ok) onConfirm(result.slug);
            }}
          >
            <Upload className="h-3.5 w-3.5" aria-hidden />
            {t('subjects.importConfirm')}
          </Button>
        </div>
      </div>
    </div>
  );
}
