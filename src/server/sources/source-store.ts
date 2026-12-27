import fs from 'fs';
import { PREVIEW_SOURCE_LIMIT } from './preview-version';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { vaultPath } from '../config/env';
import { getRawDb } from '../db/client';
import * as sourcesRepo from '../db/repos/sources-repo';
import type { Subject, SubjectId } from '@/lib/contracts';
import {
  normalizeSourcePresentation,
  type SourcePresentation,
} from './source-presentation';
import { createUrlSourceIdentity, readUrlSourceReference, URL_SOURCE_KIND } from './url-source';
import { PROMPT_SOURCE_KIND } from './prompt-source';

export interface SavedSourceResult {
  filename: string;
  id: string;
  contentHash: string;
  /** 本次调用是否创建了新的 canonical source 行。 */
  created: boolean;
}

export interface SavedUrlSourceResult extends SavedSourceResult {
  originUrl: string;
}

export const SOURCE_READER_TEXT_CAP = 120_000;

interface SourceMetadataFile {
  originalFilename?: string;
  id: string;
  subjectId: SubjectId;
  subjectSlug: string;
  filename: string;
  contentHash: string;
  savedAt: string;
  /** 网页来源的原始 URL（URL ingest 溯源用）。 */
  originUrl?: string;
  /** 链接型网页 Source 不存在 raw 文件；预览与 worker 由 originUrl 驱动。`prompt` 为提示词来源（raw 文件即简报）。 */
  kind?: typeof URL_SOURCE_KIND | typeof PROMPT_SOURCE_KIND;
  /** 提示词来源对应的主题（用户输入原文）。 */
  topic?: string;
  /** URL Source 摄入时生成的有界 Markdown 阅读正文。 */
  readerText?: string;
  readerTextTruncated?: boolean;
  /** 展示元数据：网页标题与描述（与实体类型无关，见 source-presentation.ts）。 */
  title?: string;
  description?: string;
}

function rawDirFor(subjectSlug: string): string {
  return vaultPath('raw', subjectSlug);
}

function sourcesMetaDirFor(subjectSlug: string): string {
  return vaultPath('.llm-wiki', 'sources', subjectSlug);
}

function versionFilename(filename: string, version: number): string {
  const extension = path.extname(filename);
  const suffix = (version > 1 ? `-v${version}` : '') + extension;
  let stem = filename.slice(0, filename.length - extension.length);
  const budget = 255 - Buffer.byteLength(suffix);
  if (budget < 1) throw new Error('File extension too long');
  if (Buffer.byteLength(stem) > budget) {
    let size = 0;
    stem = Array.from(stem).filter(char => (size += Buffer.byteLength(char)) <= budget).join('');
  }
  if (!stem) throw new Error('Invalid filename');
  return stem + suffix;
}

/**
 * Persist a raw source file to vault/raw/<subjectSlug>/<filename>, record its
 * hash, write a metadata JSON sidecar, and upsert the sources DB record.
 *
 * Source de-duplication is scoped by subject: the same content can exist
 * independently in two subjects.
 */
export function saveRawSource(
  subject: Pick<Subject, 'id' | 'slug'>,
  filename: string,
  content: Buffer | string,
  extra?: {
    originUrl?: string;
    presentation?: SourcePresentation;
    /** 提示词来源：写入 kind + topic，供 loader / 来源页识别。 */
    prompt?: { topic: string };
  },
): SavedSourceResult {
  const original = path.basename(filename);
  if (!original || original === '.' || original === '..') {
    throw new Error(`Invalid filename: ${filename}`);
  }

  const buf = typeof content === 'string' ? Buffer.from(content, 'utf-8') : content;
  const contentHash = createHash('sha256').update(buf).digest('hex').slice(0, 16);
  const rawDir = rawDirFor(subject.slug);
  fs.mkdirSync(rawDir, { recursive: true });
  for (const source of sourcesRepo.listSourcesByHash(subject.id, contentHash)) {
    let meta;
    try { meta = JSON.parse(source.metadataJson || '{}'); } catch { continue; }
    if ((meta?.originalFilename ?? source.filename) !== original
        || meta?.kind !== (extra?.prompt ? PROMPT_SOURCE_KIND : undefined)
        || readUrlSourceReference(source)?.originUrl !== extra?.originUrl
        || path.basename(source.filename) !== source.filename) continue;
    // 历史同名记录可能共用错误的原文。只有仍能逐字节读回时才复用。
    if (getRawSourceBuffer(subject.slug, source.filename)?.equals(buf)) {
      return { id: source.id, filename: source.filename, contentHash, created: false };
    }
  }

  let version = 1;
  let safeFilename = versionFilename(original, version);
  while (fs.existsSync(path.join(rawDir, safeFilename))
    || sourcesRepo.getSourceByFilename(subject.id, safeFilename)) {
    safeFilename = versionFilename(original, ++version);
  }
  const rawFilePath = path.join(rawDir, safeFilename);
  let candidateMetaPath: string | null = null;
  let sourceResolved = false;
  const fd = fs.openSync(rawFilePath, 'wx');
  try {
    try {
      fs.writeFileSync(fd, buf);
    } finally {
      fs.closeSync(fd);
    }
    const id = randomUUID();
    const metaDir = sourcesMetaDirFor(subject.slug);
    fs.mkdirSync(metaDir, { recursive: true });
    candidateMetaPath = path.join(metaDir, `${id}.json`);
    const presentation = extra?.presentation
      ? normalizeSourcePresentation(extra.presentation)
      : {};
    const metaContent: SourceMetadataFile = {
      id,
      subjectId: subject.id,
      subjectSlug: subject.slug,
      filename: safeFilename,
      ...(original !== safeFilename ? { originalFilename: original } : {}),
      contentHash,
      savedAt: new Date().toISOString(),
      ...(extra?.originUrl ? { originUrl: extra.originUrl } : {}),
      ...(extra?.prompt ? { kind: PROMPT_SOURCE_KIND, topic: extra.prompt.topic } : {}),
      ...(presentation.title ? { title: presentation.title } : {}),
      ...(presentation.description ? { description: presentation.description } : {}),
    };
    fs.writeFileSync(candidateMetaPath, JSON.stringify(metaContent, null, 2), 'utf-8');

    const candidate = {
      id,
      subjectId: subject.id,
      filename: safeFilename,
      contentHash,
      parsedAt: null,
      metadataJson: JSON.stringify(metaContent),
    };
    const winner = sourcesRepo.insertSourceOrGetWinner(candidate);
    sourceResolved = true;
    if (!winner.inserted) {
      // 相同 raw 路径内容一致；只清理 loser 自己 UUID 命名的 sidecar。
      try {
        fs.rmSync(candidateMetaPath, { force: true });
      } catch {
        sourcesRepo.recordSourceSidecarCleanup({
          loserId: id,
          winnerId: winner.source.id,
          subjectSlug: subject.slug,
          filename: safeFilename,
        });
      }
    }

    return {
      id: winner.source.id,
      filename: safeFilename,
      contentHash,
      created: winner.inserted,
    };
  } catch (error) {
    // winner 已确定后 raw 属于 canonical source，不能再用并发前快照覆盖。
    if (sourceResolved) throw error;
    try {
      if (candidateMetaPath) fs.rmSync(candidateMetaPath, { force: true });
    } catch {
      // best-effort
    }
    try { fs.rmSync(rawFilePath, { force: true }); } catch { /* 保留写入异常 */ }
    throw error;
  }
}

/**
 * 保存链接型 URL Source：只写 metadata sidecar + SQLite，不落地远程 HTML。
 * identity 由规范化 URL 决定，因此同一 Subject 重复提交同一 URL 会复用 canonical row。
 */
export function saveUrlSource(
  subject: Pick<Subject, 'id' | 'slug'>,
  rawUrl: string,
): SavedUrlSourceResult {
  const identity = createUrlSourceIdentity(rawUrl);
  const existing = sourcesRepo.getSourceByIdentity(
    subject.id,
    identity.contentHash,
    identity.filename,
  );
  if (existing) {
    sourcesRepo.upsertSource({ ...existing, parsedAt: null });
    return { ...identity, id: existing.id, created: false };
  }

  const id = randomUUID();
  const metaDir = sourcesMetaDirFor(subject.slug);
  fs.mkdirSync(metaDir, { recursive: true });
  const candidateMetaPath = path.join(metaDir, `${id}.json`);
  const metaContent: SourceMetadataFile = {
    id,
    subjectId: subject.id,
    subjectSlug: subject.slug,
    filename: identity.filename,
    contentHash: identity.contentHash,
    savedAt: new Date().toISOString(),
    kind: URL_SOURCE_KIND,
    originUrl: identity.originUrl,
  };

  try {
    fs.writeFileSync(candidateMetaPath, JSON.stringify(metaContent, null, 2), 'utf-8');
    const candidate = {
      id,
      subjectId: subject.id,
      filename: identity.filename,
      contentHash: identity.contentHash,
      parsedAt: null,
      metadataJson: JSON.stringify(metaContent),
    };
    const winner = sourcesRepo.insertSourceOrGetWinner(candidate);
    if (!winner.inserted) {
      try {
        fs.rmSync(candidateMetaPath, { force: true });
      } catch {
        sourcesRepo.recordSourceSidecarCleanup({
          loserId: id,
          winnerId: winner.source.id,
          subjectSlug: subject.slug,
          filename: identity.filename,
        });
      }
    }
    return {
      ...identity,
      id: winner.source.id,
      created: winner.inserted,
    };
  } catch (error) {
    try {
      fs.rmSync(candidateMetaPath, { force: true });
    } catch {
      // best-effort
    }
    throw error;
  }
}

/**
 * 写回 Source 的纯文本展示元数据（标题 / 描述）；失败不阻塞主摄入。
 * URL Source 由 worker 抓取后调用，存量网页快照 Source 由回填脚本调用。
 */
export function updateSourcePresentation(
  sourceId: string,
  presentation: SourcePresentation,
): void {
  const source = sourcesRepo.getSource(sourceId);
  const meta = getSourceMetadata(sourceId);
  if (!source || !meta) return;

  const normalized = normalizeSourcePresentation(presentation);
  const updated: Record<string, unknown> = { ...meta };
  if (normalized.title) updated.title = normalized.title;
  else delete updated.title;
  if (normalized.description) updated.description = normalized.description;
  else delete updated.description;

  const subjectSlug = typeof meta.subjectSlug === 'string' ? meta.subjectSlug : null;
  const candidatePath = subjectSlug
    ? path.join(sourcesMetaDirFor(subjectSlug), `${sourceId}.json`)
    : vaultPath('.llm-wiki', 'sources', `${sourceId}.json`);
  try {
    fs.writeFileSync(candidatePath, JSON.stringify(updated, null, 2), 'utf-8');
    sourcesRepo.upsertSource({
      ...source,
      metadataJson: JSON.stringify(updated),
    });
  } catch {
    // best-effort：展示元数据失败不应中断知识摄入。
  }
}

/**
 * 保存 URL Source 摄入时生成的 Markdown 阅读正文。
 * 只写权威 sidecar，避免把大段正文复制进 SQLite metadata cache。
 */
export function updateUrlSourceReaderText(sourceId: string, cleanText: string): void {
  const meta = getSourceMetadata(sourceId);
  if (!meta) return;

  const normalized = cleanText.trim();
  const updated: Record<string, unknown> = { ...meta };
  if (normalized) {
    updated.readerText = normalized.slice(0, SOURCE_READER_TEXT_CAP);
    if (normalized.length > SOURCE_READER_TEXT_CAP) updated.readerTextTruncated = true;
    else delete updated.readerTextTruncated;
  } else {
    delete updated.readerText;
    delete updated.readerTextTruncated;
  }

  const subjectSlug = typeof meta.subjectSlug === 'string' ? meta.subjectSlug : null;
  const candidatePath = subjectSlug
    ? path.join(sourcesMetaDirFor(subjectSlug), `${sourceId}.json`)
    : vaultPath('.llm-wiki', 'sources', `${sourceId}.json`);
  try {
    fs.writeFileSync(candidatePath, JSON.stringify(updated, null, 2), 'utf-8');
  } catch {
    // best-effort：chunks 仍可作为旧格式阅读正文的回退。
  }
}

export function getSourceMetadata(id: string): Record<string, unknown> | null {
  // Sidecar lookup: walk subject subdirectories, fall back to legacy flat path.
  const metaRoot = vaultPath('.llm-wiki', 'sources');
  if (!fs.existsSync(metaRoot)) return null;

  for (const entry of fs.readdirSync(metaRoot, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const candidate = path.join(metaRoot, entry.name, `${id}.json`);
      if (fs.existsSync(candidate)) {
        try {
          return JSON.parse(fs.readFileSync(candidate, 'utf-8'));
        } catch {
          return null;
        }
      }
    }
  }

  // Legacy flat layout
  const legacy = vaultPath('.llm-wiki', 'sources', `${id}.json`);
  if (fs.existsSync(legacy)) {
    try {
      return JSON.parse(fs.readFileSync(legacy, 'utf-8'));
    } catch {
      return null;
    }
  }
  return null;
}

export function getRawSourceContent(
  subjectSlug: string,
  filename: string
): string | null {
  const safeFilename = path.basename(filename);
  const rawDir = rawDirFor(subjectSlug);
  const candidate = path.join(rawDir, safeFilename);
  const resolved = path.resolve(candidate);
  if (resolved.startsWith(path.resolve(rawDir))) {
    try {
      return fs.readFileSync(candidate, 'utf-8');
    } catch {
      // fall through to legacy
    }
  }

  // Legacy flat layout: vault/raw/<filename>
  const legacy = vaultPath('raw', safeFilename);
  const legacyResolved = path.resolve(legacy);
  if (legacyResolved.startsWith(path.resolve(vaultPath('raw')))) {
    try {
      return fs.readFileSync(legacy, 'utf-8');
    } catch {
      return null;
    }
  }
  return null;
}

export function getRawSourceBuffer(
  subjectSlug: string,
  filename: string
): Buffer | null {
  const safeFilename = path.basename(filename);
  const rawDir = rawDirFor(subjectSlug);
  const candidate = path.join(rawDir, safeFilename);
  const resolved = path.resolve(candidate);
  if (resolved.startsWith(path.resolve(rawDir))) {
    try {
      return fs.readFileSync(candidate);
    } catch {
      // fall through to legacy
    }
  }

  const legacy = vaultPath('raw', safeFilename);
  const legacyResolved = path.resolve(legacy);
  if (legacyResolved.startsWith(path.resolve(vaultPath('raw')))) {
    try {
      return fs.readFileSync(legacy);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * 把确定性切块结果写入 metadata sidecar（权威源，SQLite 仅缓存）。
 * Best-effort —— 失败不阻塞 ingest。
 */
export function updateSourceChunks(
  sourceId: string,
  chunks: Array<{ id: string; heading: string; text: string; tokenCount: number }>
): void {
  const meta = getSourceMetadata(sourceId);
  if (!meta) return;
  const subjectSlug =
    typeof meta.subjectSlug === 'string' ? meta.subjectSlug : null;
  const candidatePath = subjectSlug
    ? path.join(sourcesMetaDirFor(subjectSlug), `${sourceId}.json`)
    : vaultPath('.llm-wiki', 'sources', `${sourceId}.json`);
  try {
    const updated = { ...meta, chunks };
    fs.writeFileSync(candidatePath, JSON.stringify(updated, null, 2), 'utf-8');
  } catch {
    // best-effort
  }
}

/** 持 vault 锁从完整索引回写，重复采集或恢复早先的提交时不能丢掉其他页的来源。 */
export function refreshSourcePageLinks(subjectId: SubjectId, sourceId: string): void {
  // 与其他 Worker 的 writeForAttempt 互斥，避免同时更新切块时丢掉其中一次写入。
  getRawDb().transaction(() => {
    if (sourcesRepo.getSource(sourceId)?.subjectId !== subjectId) return;
    const { pages } = sourcesRepo.sourceReferences(subjectId, sourceId);
    updateSourcePageLinks(sourceId, pages.map(({ slug }) => slug));
  }).immediate();
}

/**
 * Update the metadata sidecar with the slugs of pages this source contributed
 * to. The caller keeps the publication receipt if the write fails.
 */
export function updateSourcePageLinks(sourceId: string, pageSlugs: string[]): void {
  const meta = getSourceMetadata(sourceId);
  if (!meta) throw new Error(`Source metadata unavailable: ${sourceId}`);
  if (JSON.stringify(meta.linkedPages) === JSON.stringify(pageSlugs)) return;
  const subjectSlug =
    typeof meta.subjectSlug === 'string' ? meta.subjectSlug : null;
  const candidatePath = subjectSlug
    ? path.join(sourcesMetaDirFor(subjectSlug), `${sourceId}.json`)
    : vaultPath('.llm-wiki', 'sources', `${sourceId}.json`);
  // 进程在写入过程中退出也保留一份完整的元数据供下轮恢复。
  const temporary = `${candidatePath}.${randomUUID()}.tmp`;
  try {
    const updated = { ...meta, linkedPages: pageSlugs };
    fs.writeFileSync(temporary, JSON.stringify(updated, null, 2), { flag: 'wx', mode: fs.statSync(candidatePath).mode });
    fs.renameSync(temporary, candidatePath);
  } catch (error) {
    try { fs.unlinkSync(temporary); } catch { /* best-effort */ }
    throw error;
  }
}

/**
 * 删除 source 的落盘文件：subject-scoped raw 文件 + sidecar（含 legacy 平铺 sidecar）。
 * Best-effort：文件缺失/删除失败均静默。
 * 刻意**不删** legacy 平铺 raw（vault/raw/<filename>）——它按 filename 命名，
 * 可能与其他 subject 的同名 source 共享，删除有误伤风险；由 stale-source 检查兜底提示。
 */
export function deleteRawSourceFiles(
  subjectSlug: string,
  filename: string | null,
  sourceId: string,
): void {
  const candidates = [
    ...(filename ? [path.join(rawDirFor(subjectSlug), path.basename(filename))] : []),
    path.join(sourcesMetaDirFor(subjectSlug), `${sourceId}.json`),
    vaultPath('.llm-wiki', 'sources', `${sourceId}.json`), // legacy 平铺 sidecar（UUID 命名，无歧义）
  ];
  for (const p of candidates) {
    try {
      fs.rmSync(p, { force: true });
    } catch {
      // best-effort
    }
  }
}

/** 高频预览不在请求线程加载整本书。只读本主题或旧版平铺文件，超限留给独立来源阅读页。 */
export function readPreviewMetadata(
  subject: Pick<Subject, 'id' | 'slug'>,
  id: string,
): Record<string, unknown> | null {
  if (!id || path.basename(id) !== id) return null;
  const scoped = path.join(sourcesMetaDirFor(subject.slug), id + '.json');
  const file = fs.existsSync(scoped) ? scoped : vaultPath('.llm-wiki', 'sources', id + '.json');
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > PREVIEW_SOURCE_LIMIT) return null;
    const bytes = Buffer.alloc(stat.size);
    if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) return null;
    const data = JSON.parse(bytes.toString('utf8'));
    if (!data || (data.subjectId && data.subjectId !== subject.id) || (data.id && data.id !== id)) return null;
    return data;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
