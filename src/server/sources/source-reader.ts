import path from 'path';
import * as sourcesRepo from '../db/repos/sources-repo';
import {
  getSourceMetadata,
  getRawSourceContent,
  SOURCE_READER_TEXT_CAP,
} from './source-store';
import { analyzeHtmlSafety } from './html-safety';
import { checkSourceText, hasSourceBody, SourceEncodingError, sourceTextPrefix } from './source-decoding';
import { readSourcePresentation } from './source-presentation';
import { readUrlSourceReference } from './url-source';
import type { PageSourceDoc, PageSourceFormat, Subject, Source } from '@/lib/contracts';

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
