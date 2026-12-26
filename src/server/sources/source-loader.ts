import type { Source } from '@/lib/contracts';
import { parseSourceAsync, requiresBuffer } from './parser-registry';
import { getRawSourceBuffer, getRawSourceContent } from './source-store';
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
    const parsed = await parseSourceAsync(fetched.filename, fetched.content);
    return {
      kind: 'url',
      cleanText: parsed.cleanText,
      title: typeof parsed.metadata.webTitle === 'string' ? parsed.metadata.webTitle : undefined,
      description: typeof parsed.metadata.description === 'string'
        ? parsed.metadata.description
        : undefined,
    };
  }

  const readContent = dependencies.getRawSourceContent ?? getRawSourceContent;
  const readBuffer = dependencies.getRawSourceBuffer ?? getRawSourceBuffer;
  let textContent = '';
  let bufferContent: Buffer | null = null;
  // 继续任务只读取一次，以实际交给解析器的字节复核，避免检查后文件被替换。
  if (dependencies.expectedContentHash) {
    const bytes = readBuffer(subjectSlug, source.filename);
    if (!bytes || !matchesSourceHash(bytes, dependencies.expectedContentHash)) throw new SourceChangedError();
    if (requiresBuffer(source.filename)) bufferContent = bytes;
    else textContent = bytes.toString('utf8');
  } else if (requiresBuffer(source.filename)) {
    bufferContent = readBuffer(subjectSlug, source.filename);
    if (!bufferContent) throw new Error(`Source file not found: ${source.filename}`);
  } else {
    const raw = readContent(subjectSlug, source.filename);
    if (!raw) throw new Error(`Source file not found: ${source.filename}`);
    textContent = raw;
  }
  const parsed = await parseSourceAsync(source.filename, textContent, bufferContent);
  const promptReference = readPromptSourceReference(source);
  if (promptReference) {
    return {
      kind: 'prompt',
      cleanText: parsed.cleanText,
      ...(promptReference.topic ? { title: promptReference.topic } : {}),
    };
  }
  return { kind: 'raw', cleanText: parsed.cleanText };
}
