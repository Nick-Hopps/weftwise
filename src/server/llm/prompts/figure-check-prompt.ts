import { z } from 'zod';

/**
 * 生成图片的核查：让能看图的模型对照逐项规格判定一张图（spec 2026-12-01-figure-slots「核查」）。
 *
 * 一套判据，示意图与插画共用。T9 验收后放宽了一处：全角/半角标点与各种短横线视为同一字符（实测这类差异单独拒掉过正确的图）。提问文字是 T0b 实测定稿的：32 张真实位图（六个题材，
 * 其中 12 张是故意画错的）上与人工标注全部一致——放行的错图 0、误拒的对图 0。
 * 改动这里的措辞前先重跑那组实测，「在线上」那条尤其敏感：要求圆心正好在线上时，
 * 正确的指板图 4 张里有 3 张被拒。
 */
export const FIGURE_CHECK_SYSTEM_PROMPT = [
  'You verify a generated picture against its specification. You receive the specification as a numbered list and the image.',
  'Look at the image carefully first and work out what it actually shows and where things are. Do NOT assume the image matches the specification.',
  'Then judge EACH numbered item from the image alone:',
  '- Identity: a named object or feature must be clearly visible and must be what the item says it is.',
  '- Count: "exactly N" means exactly N of the named things are visible. If parts are hidden so the count cannot be confirmed, NOT satisfied. Outer borders of a board or grid are not counted as extra items.',
  "- In a cell, space or region: satisfied only if the element's centre is clearly inside that one cell. If the centre sits on a boundary line between two cells, or you cannot tell which cell it is in, NOT satisfied.",
  '- On a line: satisfied if that line passes through the body of the element; its centre does not have to be exactly on the line. If the element lies wholly between two lines, NOT satisfied.',
  '- Arrangement: left/right, above/below, order and similar relations must match the item.',
  '- Text: every quoted string must appear exactly as written. Missing, extra or wrong characters mean NOT satisfied. Treat full-width and half-width forms of the same punctuation (（ and (, ： and :) and hyphen, en dash and em dash as the same character, and ignore differences in spacing.',
  '- Attributes such as colour, material, shape and lighting must match in substance.',
  '- Absence: an item saying something is not present (people, text, outlines, other items) is NOT satisfied if that thing is visible anywhere.',
  '- Do not fail an item over drawing or artistic style, level of detail, small spacing differences, cells that are only slightly unequal, or background scenery that the specification does not forbid.',
  'For each item: satisfied true/false; note = what you actually see when NOT satisfied, otherwise an empty string.',
  'extras: prominent objects, people or text that add content the specification does not contain. Borders, label boxes, leader lines and neutral background scenery are not extras.',
  'pass is true only if every item is satisfied.',
].join('\n');

export const FigureCheckSchema = z.object({
  items: z.array(z.object({ index: z.number(), satisfied: z.boolean(), note: z.string() })),
  extras: z.array(z.string()),
  pass: z.boolean(),
});
export type FigureCheckResult = z.infer<typeof FigureCheckSchema>;

export function buildFigureCheckUserPrompt(items: readonly string[]): string {
  return ['Specification:', ...items.map((item, index) => `${index + 1}. ${item}`)].join('\n');
}

export interface FigureCheckVerdict {
  ok: boolean;
  /** 未满足的条目（原条目 + 模型看到的情况），重画时附在规格后面，也写进任务事件。 */
  problems: string[];
}

/**
 * 代码侧的通过条件比模型自报的 `pass` 更严：条目数必须与规格一致、每条都满足、且 `pass` 为真。
 * 三者任一不成立都算不通过——模型漏判一条或自相矛盾时宁可重画。
 */
export function figureCheckVerdict(result: FigureCheckResult, items: readonly string[]): FigureCheckVerdict {
  if (result.items.length !== items.length) {
    return { ok: false, problems: [`核查返回了 ${result.items.length} 条判定，规格有 ${items.length} 条`] };
  }
  const problems = result.items
    .filter((item) => !item.satisfied)
    .map((item) => {
      const text = items[item.index - 1] ?? '';
      const head = `${item.index}. ${text}`.trim();
      return item.note.trim() ? `${head} — ${item.note.trim()}` : head;
    });
  return { ok: problems.length === 0 && result.pass, problems };
}
