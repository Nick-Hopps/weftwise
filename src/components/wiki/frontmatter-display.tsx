'use client';

import type { ReactNode } from 'react';
import { Tag } from '@/components/ui/tag';
import { TagLink } from '@/components/wiki/tag-link';
import { useI18n } from '@/components/i18n-provider';

interface FrontmatterDisplayProps {
  title: string;
  tags: string[];
  sources: string[];
  created: string;
  updated: string;
  minutes?: number;
  actions?: ReactNode;
  subjectSlug?: string;
}

/** 首屏仅显示阅读线索，完整日期和来源列表在助手的「信息」页。 */
export default function FrontmatterDisplay({
  title,
  tags,
  created,
  updated,
  minutes,
  actions,
  subjectSlug,
}: FrontmatterDisplayProps) {
  const { t, formatDate } = useI18n();
  const visible = tags.filter((tag) => tag !== 'meta');
  const date = updated || created;
  return (
    <header className="mb-5 border-b border-border-subtle pb-4 sm:mb-6 sm:pb-5">
      <h1 className="font-display text-[26px] font-semibold leading-[1.3] tracking-tight text-prose-heading [overflow-wrap:anywhere] sm:text-[34px]">
        {title}
      </h1>
      {(visible.length > 0 || date || minutes || actions) && (
        <div className="mt-3.5 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-foreground-tertiary">
          {visible.length > 0 && (
            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
              <span className="sr-only">{t('wiki.frontmatter.tags')}</span>
              {visible.map((tag) =>
                subjectSlug ? (
                  <TagLink key={tag} tag={tag} subjectSlug={subjectSlug} size="base" />
                ) : (
                  <Tag key={tag} tone="neutral" size="base">
                    {tag}
                  </Tag>
                ),
              )}
            </div>
          )}
          {date && (
            <span className="inline-flex items-center gap-1.5">
              {t(updated ? 'wiki.frontmatter.updated' : 'wiki.frontmatter.created')}
              <time dateTime={date} className="tabular-nums">
                {formatDate(date, { year: 'numeric', month: 'short', day: 'numeric' })}
              </time>
            </span>
          )}
          {Boolean(minutes) && <span>{t('reader.minutes', { count: minutes! })}</span>}
          {actions}
        </div>
      )}
    </header>
  );
}
