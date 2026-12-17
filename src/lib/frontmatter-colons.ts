/**
 * 修复 LLM 手写 frontmatter 的常见错误：把 YAML key 的全角冒号「：」(U+FF1A) 改回半角 `:`。
 *
 * 仅作用于**首个 `---` 包裹的 frontmatter 区域**内、**行首 ASCII key 紧跟全角冒号**的情形
 * （如中文写作时把 `tags:` 误打成 `tags：`）。frontmatter key 契约上恒为 ASCII，故该替换
 * 不会误伤中文值（值在冒号之后或为列表项，不在行首 key 位置），正文中的全角冒号也不受影响。
 *
 * 无 frontmatter 块、或块内无可修复的全角冒号 key 时返回 `null`（避免无意义重解析、不掩盖真实错误）。
 * 纯函数。
 */
export function repairFrontmatterColons(content: string): string | null {
  const match = /^(---\r?\n)([\s\S]*?)(\r?\n---)/.exec(content);
  if (!match) return null;

  const [, open, block, close] = match;
  // 行首（含可选缩进）ASCII 字母起头的 key，紧跟全角冒号 → 修回半角冒号。
  const fixed = block.replace(/^(\s*[A-Za-z][\w-]*)：/gm, '$1:');
  if (fixed === block) return null;

  return open + fixed + close + content.slice(match[0].length);
}
