import { vi } from 'vitest';

type StorageChangeListener = (
  changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
  areaName: string,
) => void;

export interface ChromeMockHandle {
  localStore: Map<string, unknown>;
  sessionStore: Map<string, unknown>;
  reset: () => void;
}

export function installChromeMock(): ChromeMockHandle {
  const localStore = new Map<string, unknown>();
  const sessionStore = new Map<string, unknown>();
  const listeners = new Set<StorageChangeListener>();

  const makeArea = (store: Map<string, unknown>, areaName: string) => ({
    get: vi.fn(async (keys?: string | string[] | Record<string, unknown>) => {
      if (!keys) return Object.fromEntries(store.entries());
      if (typeof keys === 'string') {
        return store.has(keys) ? { [keys]: store.get(keys) } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          if (store.has(k)) out[k] = store.get(k);
        }
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [k, defVal] of Object.entries(keys)) {
        out[k] = store.has(k) ? store.get(k) : defVal;
      }
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
      for (const [k, v] of Object.entries(items)) {
        changes[k] = { oldValue: store.get(k), newValue: v };
        store.set(k, v);
      }
      for (const fn of listeners) fn(changes, areaName);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
    }),
  });

  const mockChrome = {
    storage: {
      local: makeArea(localStore, 'local'),
      session: makeArea(sessionStore, 'session'),
      onChanged: {
        addListener: vi.fn((fn: StorageChangeListener) => listeners.add(fn)),
        removeListener: vi.fn((fn: StorageChangeListener) => listeners.delete(fn)),
      },
    },
    sidePanel: {
      setPanelBehavior: vi.fn(async () => {}),
    },
    runtime: {
      sendMessage: vi.fn(),
      onMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
    tabs: {
      query: vi.fn(async () => []),
      get: vi.fn(),
      captureVisibleTab: vi.fn(),
    },
    windows: {
      getCurrent: vi.fn(async () => ({ id: 1 })),
    },
    scripting: {
      executeScript: vi.fn(async () => []),
    },
    declarativeNetRequest: {
      updateSessionRules: vi.fn(async () => {}),
    },
  };

  Object.defineProperty(globalThis, 'chrome', {
    value: mockChrome,
    writable: true,
    configurable: true,
  });

  return {
    localStore,
    sessionStore,
    reset() {
      localStore.clear();
      sessionStore.clear();
      listeners.clear();
    },
  };
}
