'use client';

import Link from 'next/link';
import { ArrowRight, BookOpen } from 'lucide-react';
import type { ReadingConnectionsData } from '@/lib/contracts';
import { useI18n } from '@/components/i18n-provider';

export function ReadingConnections({ links, subjectSlug, position }: {
  links?: ReadingConnectionsData;
  subjectSlug: string;
  position: 'before' | 'after';
}) {
  const { t } = useI18n();
  if (!links) return null;
  const before = position === 'before';
  const keys = before ? ['prerequisites', 'background'] as const : ['applications', 'next'] as const;
  const Icon = before ? BookOpen : ArrowRight;
  const rows = keys.map(key => {
    const pages = key === 'next' ? (links.next ? [links.next] : []) : links[key];
    if (!pages.length) return null;
    const label = t(`wiki.connections.${key}`);
    return (
      <nav key={key} aria-label={label} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
        <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-foreground-secondary">
          <Icon aria-hidden className="h-3.5 w-3.5 self-center" />{label}
        </span>
        {pages.map(({ slug, title }) => (
          <Link key={slug} href={`/wiki/${slug.split('/').map(encodeURIComponent).join('/')}?s=${encodeURIComponent(subjectSlug)}`}
            className="min-w-0 rounded-sm py-1 font-medium text-foreground underline decoration-foreground/25 underline-offset-4 transition-colors hover:text-link focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent [overflow-wrap:anywhere]">
            {title || slug}
          </Link>
        ))}
      </nav>
    );
  });
  if (!rows.some(Boolean)) return null;
  return before
    ? <div className="mb-6 space-y-1 border-l-2 border-accent/40 pl-3">{rows}</div>
    : <div className="mx-auto mb-6 max-w-[var(--reading-max-width)] px-5 sm:px-8"><div className="space-y-1 border-t border-border pt-4">{rows}</div></div>;
}
