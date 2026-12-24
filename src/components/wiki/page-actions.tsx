'use client';

import React from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { Columns2, FileStack, Pencil } from 'lucide-react';
import { IconButton, iconButtonVariants } from '@/components/ui/icon-button';
import { useReadingDock } from '@/components/layout/reading-dock';
import { cn } from '@/lib/cn';
import { useShortcuts } from '@/hooks/use-shortcuts';
import { useI18n } from '@/components/i18n-provider';

interface PageActionsProps {
  editHref: string;
  onEdit?: () => void;
  sourceCount: number;
  splitOn: boolean;
  onToggleSplit: () => void;
}

/** 桌面将对照、编辑放入常驻工具栏。手机保留页头入口。 */
export function PageActions({ editHref, onEdit, sourceCount, splitOn, onToggleSplit }: PageActionsProps) {
  const { t } = useI18n();
  const { key } = useShortcuts();
  const target = useReadingDock()?.actionSlot;
  const hasSources = sourceCount > 0;
  const compare = t(splitOn ? 'reader.stopCompare' : 'reader.compare');
  const edit = (
    <Link
      href={editHref}
      onClick={(event) => {
        if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.button === 0)
          onEdit?.();
      }}
      data-article-edit=""
      aria-keyshortcuts={key('edit').aria}
      data-tip={t('wiki.actions.edit') + ' · ' + key('edit').display}
      aria-label={t('wiki.actions.editLabel')}
      className={cn(
        iconButtonVariants({ size: target ? 'base' : 'sm' }),
        'tip',
        hasSources ? 'tip-b' : 'tip-br',
      )}
    >
      <Pencil aria-hidden />
    </Link>
  );
  return (
    <>
      {target &&
        createPortal(
          <>
            {hasSources && (
              <IconButton
                onClick={onToggleSplit}
                aria-pressed={splitOn}
                data-tip={compare}
                aria-label={compare}
                className={cn(
                  'tip tip-b',
                  splitOn &&
                    'bg-accent-subtle text-accent-strong hover:bg-accent-subtle hover:text-accent-strong',
                )}
              >
                <Columns2 aria-hidden />
              </IconButton>
            )}
            {edit}
          </>,
          target,
        )}
      {(!target || hasSources) && (
        <div className="inline-flex shrink-0 items-center gap-1">
          {!target && edit}
          {hasSources && (
            <button
              type="button"
              onClick={onToggleSplit}
              aria-pressed={splitOn}
              data-tip={
                splitOn ? t('wiki.actions.hideSources') : t('wiki.actions.showSources', { count: sourceCount })
              }
              aria-label={
                splitOn
                  ? t('wiki.actions.hideSourceDocuments')
                  : t('wiki.actions.showSourceDocuments', { count: sourceCount })
              }
              className="tip tip-br paper-source-link focus-ring inline-flex min-h-7 items-center gap-1.5 rounded-sm text-xs font-medium text-link hover:underline"
            >
              <FileStack className="h-3.5 w-3.5" aria-hidden />
              {t('wiki.sources.count', { count: sourceCount })}
            </button>
          )}
        </div>
      )}
    </>
  );
}
