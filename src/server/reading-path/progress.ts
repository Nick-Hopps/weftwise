import {
  ReadingWriteSchema,
  READ_DWELL_MS,
  READ_PROGRESS_THRESHOLD,
  type ReadingDetail,
  type ReadingWrite,
  type Subject,
} from '@/lib/contracts';
import { getRawDb } from '../db/client';
import { getPageBySlug, isMetaPage } from '../db/repos/pages-repo';
import { getProgress, getSeenBody, storeProgress } from '../db/repos/reading-progress-repo';
import { isCanonicalPageSlug, META_PAGE_SLUGS } from '../wiki/page-identity';
import { parseFrontmatter } from '../wiki/frontmatter';
import { readPageRawInSubject } from '../wiki/wiki-store';
import { buildUnifiedDiff } from '../wiki/unified-diff';
import { normalizeReadingBody, readingVersion } from './body-version';

export { readingVersion };

export class ReadingError extends Error {
  constructor(
    readonly code: 'missing' | 'version' | 'conflict' | 'unread',
    readonly current?: ReadingDetail,
  ) {
    super('Reading progress: ' + code);
  }
}

function readCurrent(subject: Subject, slug: string) {
  if (!isCanonicalPageSlug(slug) || META_PAGE_SLUGS.has(slug)) throw new ReadingError('missing');
  const page = getPageBySlug(subject.id, slug);
  if (!page || isMetaPage(page)) throw new ReadingError('missing');
  const raw = readPageRawInSubject(subject.slug, slug);
  if (raw === null) throw new ReadingError('missing');
  const body = parseFrontmatter(raw).body;
  const bodyVersion = readingVersion(body);
  const record = getProgress(subject.id, slug, bodyVersion);
  return { body, detail: { bodyVersion, record } };
}

export function readProgress(subject: Subject, slug: string, includeDiff = false): ReadingDetail {
  return getRawDb().transaction(() => {
    const { body, detail } = readCurrent(subject, slug);
    if (!includeDiff) return detail;
    const before = detail.record?.hasUpdate ? getSeenBody(subject.id, slug) : null;
    return {
      ...detail,
      diff:
        before === null
          ? ''
          : buildUnifiedDiff([
              { action: 'update', path: slug + '.md', before, after: normalizeReadingBody(body) },
            ]),
    };
  })();
}

/** 在写锁内重新验证文章和读者状态，不依赖客户端时钟。旧标签页不能覆盖另一台设备的新位置。 */
export function saveProgress(subject: Subject, input: ReadingWrite): ReadingDetail {
  const data = ReadingWriteSchema.parse(input);
  return getRawDb()
    .transaction(() => {
      const { body, detail } = readCurrent(subject, data.slug);
      const { record, bodyVersion } = detail;
      if (data.bodyVersion !== bodyVersion) throw new ReadingError('version', detail);
      if (data.revision !== (record?.revision ?? null)) throw new ReadingError('conflict', detail);
      if (data.action === 'acknowledge') {
        if (!record || record.furthest !== 100) throw new ReadingError('unread', detail);
        if (!record.hasUpdate) return detail;
        return { bodyVersion, record: storeProgress(subject.id, record, bodyVersion, body) };
      }
      const completed = data.visibleMs >= READ_DWELL_MS && data.peak >= READ_PROGRESS_THRESHOLD;
      const furthest = completed ? 100 : Math.max(record?.furthest ?? 1, Math.min(99, Math.floor(data.peak)));
      const replaceBaseline = completed && (record?.furthest !== 100 || record.hasUpdate);
      const stored = storeProgress(
        subject.id,
        {
          slug: data.slug,
          location: data.location,
          locationVersion: bodyVersion,
          furthest,
          updatedAt: new Date().toISOString(),
        },
        bodyVersion,
        replaceBaseline ? body : undefined,
      );
      return { bodyVersion, record: stored };
    })
    .immediate();
}
