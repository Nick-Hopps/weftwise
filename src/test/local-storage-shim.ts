/**
 * jsdom 测试用的 localStorage 垫片。
 *
 * Node ≥22 自带实验性 `globalThis.localStorage`（未给 `--localstorage-file` 时值为 undefined），
 * vitest 的 jsdom 环境不覆盖已存在的全局键，于是 jsdom 的 localStorage 没被复制进来，
 * zustand persist 会拿到 undefined 的 storage。**必须在 store 模块加载前执行**——
 * 在测试文件里用 `vi.hoisted(() => installLocalStorageShim())`，或者把本模块的 import
 * 放在所有 `@/stores/*` import 之前（ESM import 按顺序求值，本模块顶层即安装）。
 */
export function installLocalStorageShim(): void {
  const data = new Map<string, string>();
  const memoryStorage: Storage = {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => {
      data.delete(k);
    },
    setItem: (k, v) => {
      data.set(k, String(v));
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: memoryStorage,
    configurable: true,
    writable: true,
  });
}

installLocalStorageShim();
