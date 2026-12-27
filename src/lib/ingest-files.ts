import { mapConcurrent } from './concurrency';

/** 已选文件的稳定身份：名称、大小和修改时间都一致才视为同一次选择。 */
export function fileKey(file: Pick<File, 'name' | 'size' | 'lastModified'>): string {
  return `${file.name}::${file.size}::${file.lastModified}`;
}

/** 在已选文件后追加新文件，跳过重复项并保留先选顺序。 */
export function appendSelectedFiles(current: File[], incoming: File[]): File[] {
  const seen = new Set(current.map(fileKey));
  const next = [...current];
  for (const file of incoming) {
    const key = fileKey(file);
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(file);
  }
  return next;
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
