import '@testing-library/jest-dom';

// Node 26+ exposes globalThis.localStorage/sessionStorage getters that evaluate
// to `undefined` unless `--localstorage-file` is passed, preventing jsdom's
// Storage instances from attaching globally under Vitest.
function makeMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem(key: string) { return store.has(String(key)) ? store.get(String(key))! : null; },
    key(index: number) { return Array.from(store.keys())[index] ?? null; },
    removeItem(key: string) { store.delete(String(key)); },
    setItem(key: string, value: string) { store.set(String(key), String(value)); },
  };
}

function ensureWebStorage(name: 'localStorage' | 'sessionStorage') {
  let existing: Storage | undefined;
  try {
    const desc = Object.getOwnPropertyDescriptor(window, name);
    // Avoid invoking Node 26's unconfigured getter twice if it returns undefined.
    existing = desc && 'value' in desc ? (desc.value as Storage | undefined) : undefined;
  } catch {
    existing = undefined;
  }
  const value = existing && typeof existing.clear === 'function' ? existing : makeMemoryStorage();
  const targets = window === globalThis ? [globalThis] : [globalThis, window];
  for (const target of targets) {
    Object.defineProperty(target, name, {
      configurable: true,
      enumerable: true,
      writable: true,
      value,
    });
  }
}

if (typeof window !== 'undefined') {
  ensureWebStorage('localStorage');
  ensureWebStorage('sessionStorage');
}
