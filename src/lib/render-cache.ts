/** 同时限制条数和字符串总长度。按 UTF-16 码元计费，避免为测量大小再编码整份标记。 */
export function renderCache<T>(limit: number, maxUnits: number, lengthOf: (value: T) => number) {
  const entries = new Map<string, { value: T; units: number }>();
  let used = 0;
  const remove = (key: string) => {
    const entry = entries.get(key);
    if (!entry) return;
    used -= entry.units;
    entries.delete(key);
  };
  return {
    get(key: string) {
      const entry = entries.get(key);
      if (entry) {
        entries.delete(key);
        entries.set(key, entry);
      }
      return entry?.value;
    },
    set(key: string, value: T) {
      remove(key);
      const units = key.length + lengthOf(value);
      if (units > maxUnits || limit <= 0) return;
      while (entries.size >= limit || used + units > maxUnits) {
        remove(entries.keys().next().value!);
      }
      entries.set(key, { value, units });
      used += units;
    },
  };
}
