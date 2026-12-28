import { SourceInputError } from './source-input-error';
import type { Source } from '@/lib/contracts';
import { parseSource, parseSourceAsync, requiresBuffer } from './parser-registry';
import { decodeSourceBytes, hasSourceBody, storedEncoding } from './source-decoding';
import { getRawSourceBuffer, type getRawSourceContent } from './source-store';
import { fetchUrlSource, type UrlFetchCredentials } from './url-fetcher';
import { readUrlSourceReference } from './url-source';
import { matchesSourceHash, SourceChangedError } from './source-staleness';
import { readPromptSourceReference } from './prompt-source';

export interface SourceLoaderDependencies {
  fetchUrlSource?: typeof fetchUrlSource;
  getRawSourceContent?: typeof getRawSourceContent;
  getRawSourceBuffer?: typeof getRawSourceBuffer;
  credentials?: UrlFetchCredentials;
  expectedContentHash?: string;
}

export interface LoadedSourceForIngest {
  kind: 'raw' | 'url' | 'prompt';
  cleanText: string;
  title?: string;
  description?: string;
}

function requireBody(text: string): string {
  if (!hasSourceBody(text)) throw new SourceInputError('资料中没有可采集的正文，请检查文件或网页是否完整。');
  return text;
}

/** worker 的唯一 Source 正文入口：URL 现场抓取，普通文件继续从 vault/raw 读取。 */
export async function loadSourceForIngest(
  source: Source,
  subjectSlug: string,
  dependencies: SourceLoaderDependencies = {},
): Promise<LoadedSourceForIngest> {
  const urlReference = readUrlSourceReference(source);
  if (urlReference) {
    if (dependencies.expectedContentHash) throw new SourceChangedError();
    const fetchSource = dependencies.fetchUrlSource ?? fetchUrlSource;
    const fetched = dependencies.credentials
      ? await fetchSource(urlReference.originUrl, { credentials: dependencies.credentials })
      : await fetchSource(urlReference.originUrl);
    const parsed = parseSource(fetched.filename, fetched.content, fetched.baseUrl);
    return {
      kind: 'url',
      cleanText: requireBody(parsed.cleanText),
      title: typeof parsed.metadata.webTitle === 'string' ? parsed.metadata.webTitle : undefined,
      description: typeof parsed.metadata.description === 'string'
        ? parsed.metadata.description
        : undefined,
    };
  }

  const binary = requiresBuffer(source.filename);
  let textContent = '';
  let bufferContent: Buffer | null = null;
  if (!binary && !dependencies.expectedContentHash && dependencies.getRawSourceContent) {
    const raw = dependencies.getRawSourceContent(subjectSlug, source.filename);
    if (raw === null) throw new SourceInputError(`Source file not found: ${source.filename}`);
    textContent = raw;
  } else {
    // 摘要复核与解析共用同一份字节，避免检查后文件被替换。
    const readBuffer = dependencies.getRawSourceBuffer ?? getRawSourceBuffer;
    const bytes = readBuffer(subjectSlug, source.filename);
    const expected = dependencies.expectedContentHash;
    if (expected && (!bytes || !matchesSourceHash(bytes, expected))) throw new SourceChangedError();
    if (!bytes) throw new SourceInputError(`Source file not found: ${source.filename}`);
    if (!expected && !matchesSourceHash(bytes, source.contentHash)) {
      throw new SourceInputError('原件内容与上传时不一致，请核对文件并重新上传。');
    }
    if (binary) bufferContent = bytes;
    else textContent = decodeSourceBytes(bytes, source.filename, storedEncoding(source.metadataJson));
  }
  const promptReference = readPromptSourceReference(source);
  if (promptReference) {
    return {
      kind: 'prompt',
      cleanText: requireBody(textContent),
      ...(promptReference.topic ? { title: promptReference.topic } : {}),
    };
  }
  const parsed = await parseSourceAsync(source.filename, textContent, bufferContent);
  return { kind: 'raw', cleanText: requireBody(parsed.cleanText) };
}
