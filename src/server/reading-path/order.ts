/**
 * 学习路线清单的确定性修复与插入（纯函数）。
 *
 * LLM 输出只是建议：落盘前一律修成「页面集合的一个排列」，渲染侧因此永远完整。
 */

export interface Placement {
  slug: string;
  /** 插在该 slug 之后；null = 插到最前 */
  after: string | null;
}

function compareTitles(titleOf: (slug: string) => string) {
  return (a: string, b: string) => {
    const t = titleOf(a).localeCompare(titleOf(b));
    return t !== 0 ? t : a.localeCompare(b);
  };
}

/** 剔除失效 slug 并去重（保留首次出现） */
export function pruneOrder(order: readonly string[], liveSlugs: ReadonlySet<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const slug of order) {
    if (!liveSlugs.has(slug) || seen.has(slug)) continue;
    seen.add(slug);
    out.push(slug);
  }
  return out;
}

/**
 * 把模型给出的顺序修成 `allSlugs` 的一个排列：
 * - 丢未知 / 重复；
 * - 缺失页按其在 `previousOrder` 中最近的、已在结果里的前驱之后补回（无前驱补到最前）；
 * - 旧序也没有的缺失页按标题追加末尾。
 */
export function repairOrder(
  proposed: readonly string[],
  allSlugs: readonly string[],
  previousOrder: readonly string[],
  titleOf: (slug: string) => string,
): string[] {
  const all = new Set(allSlugs);
  const result = pruneOrder(proposed, all);
  const placed = new Set(result);

  let headCursor = 0;
  for (let i = 0; i < previousOrder.length; i++) {
    const slug = previousOrder[i];
    if (!all.has(slug) || placed.has(slug)) continue;
    let anchorIndex = -1;
    for (let j = i - 1; j >= 0; j--) {
      const idx = result.indexOf(previousOrder[j]);
      if (idx !== -1) {
        anchorIndex = idx;
        break;
      }
    }
    if (anchorIndex === -1) {
      result.splice(headCursor, 0, slug);
      headCursor++;
    } else {
      result.splice(anchorIndex + 1, 0, slug);
    }
    placed.add(slug);
  }

  const rest = allSlugs.filter((slug) => !placed.has(slug));
  const uniqueRest = [...new Set(rest)].sort(compareTitles(titleOf));
  return [...result, ...uniqueRest];
}

/**
 * 按锚点把新页插入清单。锚点须属于 `allowedAnchors` 或同批已放置的新页，
 * 否则该页追加末尾并返回 warning。已在清单中的 slug 先移除再放置。
 */
export function applyPlacements(
  order: readonly string[],
  placements: readonly Placement[],
  allowedAnchors: ReadonlySet<string>,
): { order: string[]; warnings: string[] } {
  const moving = new Set(placements.map((p) => p.slug));
  const result = order.filter((slug) => !moving.has(slug));
  const placedNew = new Set<string>();
  const warnings: string[] = [];
  let headCursor = 0;

  for (const placement of placements) {
    if (placedNew.has(placement.slug)) continue;
    if (placement.after === null) {
      result.splice(headCursor, 0, placement.slug);
      headCursor++;
    } else {
      const anchorAllowed = allowedAnchors.has(placement.after) || placedNew.has(placement.after);
      const anchorIndex = anchorAllowed ? result.indexOf(placement.after) : -1;
      if (anchorIndex === -1) {
        warnings.push(
          `reading-path: anchor "${placement.after}" for "${placement.slug}" is not a known candidate; appended to the end`,
        );
        result.push(placement.slug);
      } else {
        result.splice(anchorIndex + 1, 0, placement.slug);
        if (anchorIndex < headCursor) headCursor++;
      }
    }
    placedNew.add(placement.slug);
  }

  return { order: result, warnings };
}
