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
  files.forEach((file, index) => {
    const name = file.name.normalize().toLowerCase();
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const key = stem.replace(/(?:-v\d+)+$/, '') + (dot > 0 ? name.slice(dot) : '');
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
