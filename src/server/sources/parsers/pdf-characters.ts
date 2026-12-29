/** 只对全角字母数字、半角假名和连字做兼容折叠。不能让 10² 变成 102。 */
export function foldPdfCharacters(text: string) {
  return text.normalize('NFC')
    .replace(/[\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A\uFF61-\uFF9F\uFB00-\uFB06]+/g, s => s.normalize('NFKC'));
}
