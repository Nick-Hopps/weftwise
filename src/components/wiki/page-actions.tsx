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
  const hasSources = sourceCount > 0;
  // 动作条贴着正文右缘：`.tip::after` 气泡虽透明仍占滚动宽度，最右侧控件的居中气泡
  // 会伸出正文右内边距，让 main 可横滚 6px。最右侧一律用向左生长的 tip-br。
  const editTip = hasSources ? 'tip tip-b' : 'tip tip-br';

  return (
    <div className="flex shrink-0 items-center gap-1 self-start">
      <Link
        href={editHref}
        data-tip={t('wiki.actions.edit')}
        aria-label={t('wiki.actions.editLabel')}
        className={cn(iconButtonVariants({ intent: 'outline', size: 'base' }), editTip)}
      >
        <Pencil aria-hidden />
      </Link>

      {hasSources && (
        <IconButton
          intent={splitOn ? 'primary' : 'outline'}
          size="base"
          onClick={onToggleSplit}
          data-tip={splitOn ? t('wiki.actions.hideSources') : t('wiki.actions.showSources', { count: sourceCount })}
          aria-label={splitOn ? t('wiki.actions.hideSourceDocuments') : t('wiki.actions.showSourceDocuments', { count: sourceCount })}
          className="tip tip-br !w-auto gap-1 px-2 text-xs"
        >
          <FileStack aria-hidden /> {t('wiki.sources.count', { count: sourceCount })}
        </IconButton>
      )}
    </div>
  );
}
