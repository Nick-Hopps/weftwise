/** 按最近访问顺序淘汰。只保存成功生成的静态标记，不保留 DOM 或页面上下文。 */
export function renderCache<T = string>(limit: number) {
  const entries = new Map<string, T>();
  return {
    get(key: string) {
      const html = entries.get(key);
      if (html !== undefined) {
        entries.delete(key);
        entries.set(key, html);
      }
      return html;
    },
    set(key: string, html: T) {
      entries.delete(key);
      entries.set(key, html);
      if (entries.size > limit) entries.delete(entries.keys().next().value!);
    },
  };
}
