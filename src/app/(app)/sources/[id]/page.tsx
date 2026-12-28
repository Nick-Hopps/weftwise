import path from 'path';
import Link from 'next/link';
import { getSource } from '@/server/db/repos/sources-repo';
import { getById as getSubjectById } from '@/server/db/repos/subjects-repo';
import { analyzeHtmlSafety } from '@/server/sources/html-safety';
import { readUrlSourceReference } from '@/server/sources/url-source';
import { readPromptSourceReference } from '@/server/sources/prompt-source';
import { readLocalSourceText, readUrlSourceReaderContent } from '@/server/sources/source-reader';
import { SourceViewer } from '../../_components/source-viewer';
import { PageSubjectSync } from '@/components/subjects/page-subject-sync';
import { decodeRouteSegment } from '@/lib/route-params';
import type { PageSourceFormat } from '@/lib/contracts';
import { getServerI18n } from '@/lib/i18n/server';

export const runtime = 'nodejs';

function formatFor(filename: string): PageSourceFormat {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ext === '.md' || ext === '.mdx') return 'markdown';
  if (ext === '.html' || ext === '.htm') return 'html';
  return 'text';
}

export default async function SourcePage({ params }: { params: Promise<{ id: string }> }) {
  const { t } = await getServerI18n();
  const { id: rawId } = await params;
  const id = decodeRouteSegment(rawId);
  const source = getSource(id);
  const subject = source ? getSubjectById(source.subjectId) : null;

  if (!source || !subject) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-sm font-medium text-foreground">{t('source.notFound')}</p>
        <p className="max-w-sm text-xs text-foreground-secondary">
          {t('source.missingDescription')}
        </p>
        <Link href="/" className="text-xs font-medium text-accent hover:underline">
          {t('source.backDashboard')}
        </Link>
      </div>
    );
  }

  const urlReference = readUrlSourceReference(source);
  const format = urlReference ? 'html' : formatFor(source.filename);
  const local = !urlReference && format !== 'pdf' ? readLocalSourceText(subject.slug, source) : undefined;
  const content = format === 'markdown' || format === 'text' ? local?.content ?? undefined : undefined;
  const htmlSafety =
    format === 'html' && local && !local.encodingError
      ? analyzeHtmlSafety(local.content ?? '')
      : undefined;
  const readerContent = urlReference
    ? readUrlSourceReaderContent(source.id)
    : { text: undefined, truncated: false };

  return (
    <>
      {/* 来源页的 subject 由 source 自身决定：客户端 store / 记忆页跟随它。*/}
      <PageSubjectSync subject={{ id: subject.id, slug: subject.slug }} />
      <SourceViewer
        id={source.id}
        filename={source.filename}
        format={format}
        encodingError={local?.encodingError}
        content={content}
        htmlSafety={htmlSafety}
        sourceUrl={urlReference?.originUrl}
        isPromptSource={readPromptSourceReference(source) !== null}
        readerText={readerContent.text}
        readerTextTruncated={readerContent.truncated}
      />
    </>
  );
}
