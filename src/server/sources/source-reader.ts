import path from 'path';
import { localSourceMatches, sourceLabel } from '@/lib/source-label';
import * as sourcesRepo from '../db/repos/sources-repo';
import {
  getSourceMetadata,
  getRawSourceContent,
  SOURCE_READER_TEXT_CAP,
} from './source-store';
import { analyzeHtmlSafety } from './html-safety';
import { checkSourceText, hasSourceBody, SourceEncodingError, sourceTextPrefix } from './source-decoding';
import { readSourcePresentation, SOURCE_TITLE_MAX_LENGTH } from './source-presentation';
import { readUrlSourceReference, urlSourceDisplayTitle } from './url-source';
import { readPromptSourceReference } from './prompt-source';
import { validateHttpUrl } from './url-safety';
import type { PageSourceDoc, PageSourceFormat, PageSourceInfo, Subject, Source } from '@/lib/contracts';

/** Per-source content caps — sources can be whole books, so we never ship the
 *  full text to the client; we send enough to "trace a claim to its origin". */
interface SidecarChunk {
  id?: string;
  heading?: string;
  text?: string;
}

interface SourceSidecar {
  savedAt?: string;
  chunks?: SidecarChunk[];
  readerText?: string;
  readerTextTruncated?: boolean;
  readerTextTail?: string;
}

export interface UrlSourceReaderContent {
  text?: string;
  truncated: boolean;
}

const LEGACY_OVERLAP_MIN = 24;
const LEGACY_OVERLAP_MAX = 4_000;

function exactSuffixPrefixOverlap(left: string, right: string): number {
  const max = Math.min(left.length, right.length, LEGACY_OVERLAP_MAX);
  for (let length = max; length >= LEGACY_OVERLAP_MIN; length -= 1) {
    if (left.endsWith(right.slice(0, length))) return length;
  }
  return 0;
}

function reconstructLegacyReaderText(chunks: SidecarChunk[]): string {
  let result = '';
  for (const chunk of chunks) {
    if (typeof chunk.text !== 'string' || !chunk.text) continue;
    if (!result) {
      result = chunk.text;
      continue;
    }
    const overlap = exactSuffixPrefixOverlap(result, chunk.text);
    result += chunk.text.slice(overlap);
    if (result.length > SOURCE_READER_TEXT_CAP) break;
  }
  return result;
}

function readerContentFromSidecar(sidecar: SourceSidecar): UrlSourceReaderContent {
  const persisted = typeof sidecar.readerText === 'string' ? sidecar.readerText : null;
  const full = persisted ?? reconstructLegacyReaderText(
    Array.isArray(sidecar.chunks) ? sidecar.chunks : [],
  );
  const text = full ? sourceTextPrefix(full, SOURCE_READER_TEXT_CAP) : undefined;
  return {
    ...(text ? { text } : {}),
    truncated:
      sidecar.readerTextTruncated === true || full.length > SOURCE_READER_TEXT_CAP,
  };
}

export function readUrlSourceReaderContent(sourceId: string): UrlSourceReaderContent {
  const sidecar = (getSourceMetadata(sourceId) as SourceSidecar | null) ?? {};
  return readerContentFromSidecar(sidecar);
}

/** 采集只接受保存的全文。历史阅读片段的重叠长度无法可靠推断。 */
export function readUrlSourceIngestText(sourceId: string): string | undefined {
  const meta = getSourceMetadata(sourceId) as SourceSidecar | null;
  if (typeof meta?.readerText !== 'string') return;
  const { readerText, readerTextTruncated, readerTextTail } = meta;
  if (readerTextTruncated && !readerTextTail) return;
  if (readerTextTail !== undefined && (!readerTextTruncated || typeof readerTextTail !== 'string')) return;
  const text = checkSourceText(readerText + (readerTextTail ?? ''));
  return hasSourceBody(text) ? text : undefined;
}

function formatFor(filename: string): PageSourceFormat {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ext === '.md' || ext === '.mdx') return 'markdown';
  if (ext === '.html' || ext === '.htm') return 'html';
  return 'text';
}

const FORMAT_LABEL: Record<PageSourceFormat, string> = {
  pdf: 'PDF',
  markdown: 'Markdown',
  html: 'HTML',
  text: 'Text',
};

/**
 * Assemble the source documents a page was written from, ready for the split
 * reading view. Pulls parsed text from the metadata sidecar (`chunks`) and the
 * original file from `vault/raw/`, capping content for large sources.
 */
export function readPageSources(
  subject: Pick<Subject, 'id' | 'slug'>,
  pageSlug: string,
): PageSourceDoc[] {
  return readSourceDocuments(subject, sourcesRepo.getSourcesForPage(subject.id, pageSlug));
}

/** 解码失败时不能把缺失原件的回退内容当作当前原文。 */
export function readLocalSourceText(subjectSlug: string, source: Source) {
  try {
    return { content: getRawSourceContent(subjectSlug, source.filename, source.metadataJson) };
  } catch (error) {
    if (!(error instanceof SourceEncodingError)) throw error;
    return { content: null, encodingError: true as const };
  }
}

/** 单来源与阅读对照复用格式、正文上限、URL 本地快照和 HTML 隔离规则。 */
export function readSourceDocuments(subject: Pick<Subject, 'id' | 'slug'>, sources: Source[]): PageSourceDoc[] {
  const docs: PageSourceDoc[] = [];
  const times = new Map<string, string>();

  for (const src of sources) {
    if (src.subjectId !== subject.id) continue;
    const urlReference = readUrlSourceReference(src);
    const format = urlReference ? 'html' : formatFor(src.filename);
    const sidecar = (getSourceMetadata(src.id) as SourceSidecar | null) ?? {};
    const stamp = sidecar.savedAt ?? src.parsedAt ?? '';
    times.set(src.id, stamp);
    const added = stamp.slice(0, 10);
    const { title } = readSourcePresentation(src);

    const base = { id: src.id, name: src.filename, title, format, added } as PageSourceDoc;

    if (urlReference) {
      const readerContent = readerContentFromSidecar(sidecar);
      docs.push({
        ...base,
        meta: 'Web',
        sourceUrl: urlReference.originUrl,
        ...(readerContent.text ? { text: readerContent.text } : {}),
        readerTextTruncated: readerContent.truncated,
      });
      continue;
    }

    // pdf 在客户端由浏览器原生阅读器加载，只下发元数据。
    if (format === 'pdf') {
      docs.push({ ...base, meta: FORMAT_LABEL[format] });
      continue;
    }

    const { content: raw, encodingError } = readLocalSourceText(subject.slug, src);
    if (encodingError) {
      docs.push({ ...base, meta: FORMAT_LABEL[format], encodingError });
      continue;
    }
    // html：读原文做启发式危险扫描，只下发 verdict（仍不下发 HTML 正文 payload，
    // iframe 通过 /api/sources/<id>/raw 自行加载完整文件）。
    if (format === 'html') {
      docs.push({ ...base, meta: FORMAT_LABEL[format], htmlSafety: analyzeHtmlSafety(raw ?? '') });
      continue;
    }

    // markdown / text —— 优先用原始文件，回退到解析后的 chunks。
    const chunks = Array.isArray(sidecar.chunks) ? sidecar.chunks : [];
    const full = raw ?? chunks.map((c) => c.text ?? '').join('\n\n');
    const content = sourceTextPrefix(full, SOURCE_READER_TEXT_CAP);
    const truncated = full.length > content.length;
    docs.push({ ...base, meta: FORMAT_LABEL[format], text: content, truncated });
  }

  return docs.sort((a, b) => times.get(a.id)!.localeCompare(times.get(b.id)!)
    || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }) || a.id.localeCompare(b.id));
}

export { sourceLabel };

function snapshotAddress(source: Source): string | undefined {
  try {
    const meta = JSON.parse(source.metadataJson);
    if (meta?.kind === undefined && typeof meta?.snapshotUrl === 'string') {
      return validateHttpUrl(meta.snapshotUrl).href;
    }
  } catch { /* 旧快照仍可按文件名打开，不猜网址。 */ }
}

/** 标题在入库时可能恰好截掉网址的 @ 和主机。原主题与展示标题一致时先脱敏再限长。
 * 缺原题的显示与手写出处共用 sourceLabel 的长度边界保护。 */
function sourceInfoTitle(title: string, topic?: string): string {
  const limit = SOURCE_TITLE_MAX_LENGTH;
  if (title.length < limit - 1) return sourceLabel(title);
  const full = topic?.replace(/\s+/g, ' ').trim();
  const safe = full && full.length > limit && full.slice(0, limit).trimEnd() === title
    ? sourceLabel(full)
    : sourceLabel(title);
  return sourceTextPrefix(safe, limit);
}

/** 只读同主题索引，既不读原件和分块，也不触发抓取。页头先列，未写进页头的来源随后补齐。 */
export function readPageSourceInfo(subject: Pick<Subject, 'id' | 'slug'>, slug: string, declared: string[]): PageSourceInfo[] {
  const linked = sourcesRepo.getSourcesForPage(subject.id, slug)
    .filter(s => s.subjectId === subject.id)
    .map(source => {
      const url = readUrlSourceReference(source);
      const address = url?.originUrl ?? snapshotAddress(source);
      const title = url ? urlSourceDisplayTitle(url) : readSourcePresentation(source).title;
      const prompt = url || address ? null : readPromptSourceReference(source);
      const kind = url ? 'url' : address ? 'snapshot' : prompt ? 'prompt' : 'file';
      const item = {
        id: source.id, kind, name: sourceLabel(source.filename),
        ...(title && { title: sourceInfoTitle(title, prompt?.topic) }), ...(address && { urlLabel: sourceLabel(address) }),
      } satisfies PageSourceInfo;
      return { item, name: source.filename, title, address };
    });
  const result = new Map<string, PageSourceInfo>();
  const add = ({ item }: typeof linked[number]) => result.set('id:' + item.id, item);
  for (const raw of declared) {
    const entry = raw.trim();
    if (!entry) continue;
    if (/^https?:\/\//i.test(entry)) {
      let address: string | undefined;
      try { address = validateHttpUrl(entry).href; } catch { /* 仅作手写说明 */ }
      const urls = address ? linked.filter(s => s.address === address) : [];
      if (urls.length) {
        urls.forEach(add);
        continue;
      }
    } else {
      const matches = localSourceMatches(linked, entry, subject.slug);
      if (matches.length === 1) {
        add(matches[0]);
        continue;
      }
    }
    result.set('manual:' + entry, { kind: 'manual', name: sourceLabel(entry) });
  }
  linked.forEach(add);
  return [...result.values()];
}
