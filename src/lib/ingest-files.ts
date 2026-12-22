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
