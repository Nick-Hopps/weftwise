'use client';

import React from 'react';
import Link from 'next/link';
import { FileStack, Pencil } from 'lucide-react';
import { IconButton, iconButtonVariants } from '@/components/ui/icon-button';
import { cn } from '@/lib/cn';
import { useI18n } from '@/components/i18n-provider';

interface PageActionsProps {
  editHref: string;
  sourceCount: number;
  splitOn: boolean;
  onToggleSplit: () => void;
}

/** 阅读页标题行右侧的统一图标动作条：Edit / Sources 并排。 */
export function PageActions({
  editHref,
  sourceCount,
  splitOn,
  onToggleSplit,
}: PageActionsProps) {
  const { t } = useI18n();

  return (
    <div className="flex shrink-0 items-center gap-1 self-start">
      <Link
        href={editHref}
        data-tip={t('wiki.actions.edit')}
        aria-label={t('wiki.actions.editLabel')}
        className={cn(iconButtonVariants({ intent: 'outline', size: 'base' }), 'tip tip-b')}
      >
        <Pencil aria-hidden />
      </Link>

      {sourceCount > 0 && (
        <IconButton
          intent={splitOn ? 'primary' : 'outline'}
          size="base"
          onClick={onToggleSplit}
          data-tip={splitOn ? t('wiki.actions.hideSources') : t('wiki.actions.showSources', { count: sourceCount })}
          aria-label={splitOn ? t('wiki.actions.hideSourceDocuments') : t('wiki.actions.showSourceDocuments', { count: sourceCount })}
          className="tip tip-b"
        >
          <FileStack aria-hidden />
        </IconButton>
      )}
    </div>
  );
}
