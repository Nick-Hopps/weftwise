import type { ChangesetEntry } from '@/lib/contracts';

/**
 * 由一次操作的 changeset 条目计算回滚（inverse）条目。
 * - fileAtPreHead(path): 该文件在操作前（preHead）的内容；不存在返回 null
 * - currentExists(path): 该文件当前是否存在（决定 inverse 用 create 还是 update）
 *
 * 判定：
 *   preHead 无该文件        → delete（操作新建了它）
 *   preHead 有 + 当前存在   → update（恢复旧内容）
 *   preHead 有 + 当前不存在 → create（重建旧内容）
 */
export function buildRevertEntries(
  originalEntries: ChangesetEntry[],
  fileAtPreHead: (path: string) => string | null,
  currentExists: (path: string) => boolean,
): ChangesetEntry[] {
  const seen = new Set<string>();
  const result: ChangesetEntry[] = [];
  const reverseMoveBySourcePath = new Map(
    originalEntries
      .filter((entry) => !entry.auxiliary && entry.action === 'create' && entry.movedFromPath)
      .map((entry) => [entry.movedFromPath!, entry.path] as const),
  );
  for (const entry of originalEntries) {
    if (seen.has(entry.path)) continue;
    seen.add(entry.path);
    // auxiliary 的种类要一起带走：只留 `auxiliary: true` 会让资产条目在校验时
    // 掉进 source sidecar 分支被拒，整次回滚失败（配图/并入例图的操作都会中招）。
    const auxiliary = entry.auxiliary
      ? {
        auxiliary: true as const,
        ...(entry.auxiliaryKind ? { auxiliaryKind: entry.auxiliaryKind } : {}),
        ...(entry.assetFor ? { assetFor: entry.assetFor } : {}),
      }
      : {};
    const prior = fileAtPreHead(entry.path);
    if (entry.auxiliaryKind === 'asset' && prior !== null) {
      // 资产文件名按资产 id 生成、从不原地改写，走到这里说明前提被打破了；
      // 文本读取还原不了二进制，宁可明确拒绝也不写回一份损坏的图。
      throw new Error(`Cannot revert asset "${entry.path}": binary assets are not restorable.`);
    }
    if (prior === null) {
      result.push({ action: 'delete', path: entry.path, content: null, ...auxiliary });
    } else if (currentExists(entry.path)) {
      result.push({ action: 'update', path: entry.path, content: prior, ...auxiliary });
    } else {
      result.push({
        action: 'create', path: entry.path, content: prior, ...auxiliary,
        ...(reverseMoveBySourcePath.has(entry.path)
          ? { movedFromPath: reverseMoveBySourcePath.get(entry.path) }
          : {}),
      });
    }
  }
  return result;
}
