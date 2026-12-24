'use client';

import Link from 'next/link';
import { Paperclip } from 'lucide-react';
import type { ReadingConnectionsData } from '@/lib/contracts';
import { useI18n } from '@/components/i18n-provider';

export function ReadingConnections({ links, subjectSlug }: {
  links?: ReadingConnectionsData;
  subjectSlug: string;
}) {
  const { t } = useI18n();
  if (!links) return null;
  const keys = ['prerequisites', 'background'] as const;
  const rows = keys.map(key => {
    const pages = links[key];
    if (!pages.length) return null;
    const label = t(`wiki.connections.${key}`);
    return (
      <nav key={key} aria-label={label} className="paper-note">
        <span className="paper-note-label">
          <Paperclip aria-hidden />{label}
        </span>
        {pages.map(({ slug, title }) => (
          <Link key={slug} href={`/wiki/${slug.split('/').map(encodeURIComponent).join('/')}?s=${encodeURIComponent(subjectSlug)}`} className="focus-ring">
            {title || slug}
          </Link>
        ))}
      </nav>
    );
  });
  if (!rows.some(Boolean)) return null;
  return <div className="paper-notes">{rows}</div>;
}
