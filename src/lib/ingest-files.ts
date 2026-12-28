import { mapConcurrent } from './concurrency';

/** 只用名称、大小和修改时间筛出可能重复的文件。 */
export function fileKey(file: Pick<File, 'name' | 'size' | 'lastModified'>): string {
  return `${file.name}::${file.size}::${file.lastModified}`;
}

function readPart(blob: Blob): Promise<ArrayBuffer> {
  if (blob.arrayBuffer) return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

async function sameBytes(left: File, right: File): Promise<boolean> {
  if (left === right) return true;
  if (left.type !== right.type) return false;
  const step = 1024 * 1024;
  try {
    for (let at = 0; at < left.size; at += step) {
      const a = new Uint8Array(await readPart(left.slice(at, at + step)));
      const b = new Uint8Array(await readPart(right.slice(at, at + step)));
      if (a.length !== b.length || !a.every((byte, i) => byte === b[i])) return false;
    }
    return true;
  } catch {
    // 无法读取时不能断言是重复项，保留用户选择，上传时逐个显示结果。
    return false;
  }
}

async function compareCandidates(combined: File[], groups: Map<string, File[]>): Promise<File[]> {
  const duplicates = new Set<File>();
  for (const candidates of groups.values()) {
    if (candidates.length < 2) continue;
    const kept: File[] = [];
    for (const file of candidates) {
      for (const previous of kept) {
        if (await sameBytes(previous, file)) {
          duplicates.add(file);
          break;
        }
      }
      if (!duplicates.has(file)) kept.push(file);
    }
  }
  return combined.filter(file => !duplicates.has(file));
}

/** 通常同步追加，只有候选冲突时才分片读字节。 */
export function appendSelectedFiles(current: File[], incoming: File[]): File[] | Promise<File[]> {
  const combined = [...new Set(current.concat(incoming))];
  const groups = new Map<string, File[]>();
  for (const file of combined) {
    const key = fileKey(file);
    const group = groups.get(key);
    if (group) group.push(file);
    else groups.set(key, [file]);
  }
  return groups.size === combined.length ? combined : compareCandidates(combined, groups);
}

/** 每个请求可能包含 50 MB 原件。文件名相同或可能占用同一 -vN 版本时按选择顺序上传。 */
const UPLOAD_CONCURRENCY = 3;

export async function uploadSelectedFiles<T>(
  files: readonly File[],
  upload: (file: File) => Promise<T>,
): Promise<PromiseSettledResult<T>[]> {
  const groups = new Map<string, number[]>();
  const encoder = new TextEncoder();
  const mayTruncate = new Set<string>();
  const names = files.map(file => {
    // 对齐 Request.formData() 对 multipart 文件名的三种转义，以及来源库的 basename。
    // 只用来判断哪些请求可能占用同一文件名，不改原文件或回执。
    const filename = file.name.slice(file.name.lastIndexOf('/') + 1)
      .replace(/%22/g, '"').replace(/%0a/gi, '\n').replace(/%0d/gi, '\r');
    const name = filename.normalize().toLowerCase();
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : '';
    // source-store.versionFilename 按原始 UTF-8 字节截断主名。版本号未知，预留最长数字后缀。
    if (encoder.encode(file.name + '-v' + Number.MAX_SAFE_INTEGER).length > 255) mayTruncate.add(extension);
    return { stem, extension };
  });
  names.forEach(({ stem, extension }, index) => {
    // 截断可能把不同主名变成同一版本名，此时只串行这一扩展名的文件。
    const key = mayTruncate.has(extension) ? extension : stem.replace(/(?:-v\d+)+$/, '') + extension;
    const group = groups.get(key);
    if (group) group.push(index);
    else groups.set(key, [index]);
  });
  const results = new Array<PromiseSettledResult<T>>(files.length);
  await mapConcurrent([...groups.values()], UPLOAD_CONCURRENCY, async indices => {
    for (const index of indices) {
      try {
        results[index] = { status: 'fulfilled', value: await upload(files[index]) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  });
  return results;
}
