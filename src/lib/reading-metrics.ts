/** 页头估时与信息栏共用字词口径。中文按汉字，其余按词，跳过 Markdown 标点与链接地址。 */
export function readingMetrics(markdown: string) {
  const text = markdown.replace(/\]\([^\n)]*\)/g, ']').replace(/(\p{Script=Han})/gu, ' $1 ');
  const words = text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  return { words, minutes: Math.ceil(words / 250) };
}
