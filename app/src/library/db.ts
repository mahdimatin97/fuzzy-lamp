// Minimal promise wrapper around IndexedDB (the library's persistent storage).

export const STORES = ['tracks', 'files', 'analysis', 'playlists', 'history', 'settings'] as const;
export type StoreName = (typeof STORES)[number];

export interface Db {
  get<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined>;
  getAll<T>(store: StoreName): Promise<T[]>;
  put(store: StoreName, value: unknown, key?: IDBValidKey): Promise<IDBValidKey>;
  delete(store: StoreName, key: IDBValidKey): Promise<void>;
  clear(store: StoreName): Promise<void>;
  close(): void;
}

const req = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

export function openDb(name = 'hdj-library', factory: IDBFactory = indexedDB): Promise<Db> {
  return new Promise((resolve, reject) => {
    const open = factory.open(name, 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      // keyPath stores hold records with an `id`; the others use explicit keys
      if (!db.objectStoreNames.contains('tracks')) db.createObjectStore('tracks', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('analysis')) db.createObjectStore('analysis');
      if (!db.objectStoreNames.contains('playlists')) db.createObjectStore('playlists', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('history')) db.createObjectStore('history', { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings');
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const store = (name: StoreName, mode: IDBTransactionMode) => db.transaction(name, mode).objectStore(name);
      resolve({
        get: (s, k) => req(store(s, 'readonly').get(k)),
        getAll: (s) => req(store(s, 'readonly').getAll()),
        put: (s, v, k) => req(k === undefined ? store(s, 'readwrite').put(v) : store(s, 'readwrite').put(v, k)),
        delete: async (s, k) => {
          await req(store(s, 'readwrite').delete(k));
        },
        clear: async (s) => {
          await req(store(s, 'readwrite').clear());
        },
        close: () => db.close(),
      });
    };
  });
}
