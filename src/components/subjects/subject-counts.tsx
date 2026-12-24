'use client';

import { BookOpen, FileText } from 'lucide-react';
import type { SubjectListEntry } from '@/lib/contracts';
import { useI18n } from '@/components/i18n-provider';

export function SubjectCounts({ subject }: { subject: SubjectListEntry }) {
  const { t } = useI18n();
  return (
    <>
      <span className="subject-meta-item">
        <FileText aria-hidden />
        {t('subjects.pages', { count: subject.pageCount })}
      </span>
      {subject.sourceCount !== undefined && (
        <span className="subject-meta-item">
          <BookOpen aria-hidden />
          {t('subjects.sources', { count: subject.sourceCount })}
        </span>
      )}
    </>
  );
}
