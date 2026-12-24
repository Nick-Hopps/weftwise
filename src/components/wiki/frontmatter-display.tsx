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
    <header className="paper-frontmatter">
      <h1 className="font-display text-[26px] font-semibold leading-[1.3] tracking-tight text-prose-heading [overflow-wrap:anywhere] sm:text-[34px]">
        {title}
      </h1>
      {(visible.length > 0 || date || minutes || actions) && (
        <div className="meta-row mt-4 text-xs text-foreground-tertiary">
          {visible.length > 0 && (
            <>
              <span className="sr-only">{t('wiki.frontmatter.tags')}</span>
              <div className="paper-tags min-w-0 max-w-full">
                {visible.map((tag) =>
                  subjectSlug ? (
                    <TagLink key={tag} tag={tag} subjectSlug={subjectSlug} size="base" />
                  ) : (
                    <Tag key={tag} tone="neutral" size="base" className="paper-tag">
                      {tag}
                    </Tag>
                  ),
                )}
              </div>
            </>
          )}
          {visible.length > 0 && (date || minutes || actions) && (
            <span aria-hidden className="paper-meta-divider" />
          )}
          {date && (
            <span className="paper-stamp">
              {t(updated ? 'wiki.frontmatter.updated' : 'wiki.frontmatter.created')}
              <time dateTime={date} className="tabular-nums">
                {formatDate(date, { year: 'numeric', month: 'short', day: 'numeric' })}
              </time>
            </span>
          )}
          {Boolean(minutes) && (
            <span className="paper-minutes">{t('reader.minutes', { count: minutes! })}</span>
          )}
          {actions}
        </div>
      )}
    </header>
  );
}
