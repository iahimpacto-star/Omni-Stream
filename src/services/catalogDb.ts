import type { CatalogDbPayload, MediaItem } from '../types/media';

const DB_NAME = 'omnistream_catalog_db';
const DB_VERSION = 2;
const STORE_CATALOG = 'catalogs';
const STORE_TMDB = 'tmdb_cache';
const STORE_DISCOVER = 'discover_cache';

export const CATALOG_CACHE_VERSION = 'catalog_v2';
const CACHE_SCHEMA_MARKER_KEY = 'omnistream_catalog_cache_schema_v2';
const CACHE_SCHEMA_EXPECTED_VALUE = 'catalog_v2_es-ES';

export function buildCatalogCacheKey(
  language: string,
  scope: string,
  identifier: string
): string {
  const safeLang = (language || 'es-ES').trim() || 'es-ES';
  return `${CATALOG_CACHE_VERSION}_${safeLang}:${scope}:${identifier}`;
}

export async function invalidateLegacyEnglishCatalogCache(): Promise<boolean> {
  try {
    if (typeof localStorage !== 'undefined') {
      const current = localStorage.getItem(CACHE_SCHEMA_MARKER_KEY);
      if (current === CACHE_SCHEMA_EXPECTED_VALUE) {
        return false;
      }
      await clearDiscoverCache();
      await clearTmdbCache();
      localStorage.setItem(CACHE_SCHEMA_MARKER_KEY, CACHE_SCHEMA_EXPECTED_VALUE);
      return true;
    }
  } catch {
    // Ignore storage access errors
  }
  return false;
}

export interface TmdbCacheEntry {
  key: string;
  updatedAt: number;
  found: boolean;
  data?: Partial<MediaItem>;
}

export interface DiscoverCacheEntry<T = unknown> {
  key: string;
  updatedAt: number;
  data: T;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

function openDb(): Promise<IDBDatabase> {
  if (!isIndexedDbAvailable()) {
    return Promise.reject(new Error('IndexedDB no disponible'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_CATALOG)) {
        db.createObjectStore(STORE_CATALOG);
      }
      if (!db.objectStoreNames.contains(STORE_TMDB)) {
        db.createObjectStore(STORE_TMDB, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_DISCOVER)) {
        db.createObjectStore(STORE_DISCOVER, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('No se pudo abrir IndexedDB'));
    };
  });

  return dbPromise;
}

export async function loadCatalogFromDb(): Promise<CatalogDbPayload> {
  const empty: CatalogDbPayload = { customMedia: [], customChannels: [], customEpg: [] };
  if (!isIndexedDbAvailable()) return empty;
  try {
    const db = await openDb();
    return await new Promise<CatalogDbPayload>((resolve) => {
      const tx = db.transaction(STORE_CATALOG, 'readonly');
      const store = tx.objectStore(STORE_CATALOG);
      const reqMedia = store.get('customMedia');
      const reqChannels = store.get('customChannels');
      const reqEpg = store.get('customEpg');

      tx.oncomplete = () => {
        resolve({
          customMedia: Array.isArray(reqMedia.result) ? reqMedia.result : [],
          customChannels: Array.isArray(reqChannels.result) ? reqChannels.result : [],
          customEpg: Array.isArray(reqEpg.result) ? reqEpg.result : [],
        });
      };
      tx.onerror = () => resolve(empty);
    });
  } catch {
    return empty;
  }
}

export async function saveCatalogToDb(payload: CatalogDbPayload): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_CATALOG, 'readwrite');
      const store = tx.objectStore(STORE_CATALOG);
      store.put(payload.customMedia, 'customMedia');
      store.put(payload.customChannels, 'customChannels');
      store.put(payload.customEpg, 'customEpg');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Gracefully ignore storage quota / private mode failures
  }
}

export async function saveCatalogSliceToDb<K extends keyof CatalogDbPayload>(
  key: K,
  value: CatalogDbPayload[K]
): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_CATALOG, 'readwrite');
      tx.objectStore(STORE_CATALOG).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Gracefully ignore storage quota / private mode failures
  }
}

export async function clearCatalogDb(): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction([STORE_CATALOG, STORE_TMDB, STORE_DISCOVER], 'readwrite');
      tx.objectStore(STORE_CATALOG).clear();
      tx.objectStore(STORE_TMDB).clear();
      tx.objectStore(STORE_DISCOVER).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function getDiscoverCache<T>(key: string, ttlMs: number): Promise<T | null> {
  if (!isIndexedDbAvailable()) return null;
  try {
    const db = await openDb();
    const entry = await new Promise<DiscoverCacheEntry<T> | null>((resolve) => {
      const tx = db.transaction(STORE_DISCOVER, 'readonly');
      const req = tx.objectStore(STORE_DISCOVER).get(key);
      req.onsuccess = () => resolve((req.result as DiscoverCacheEntry<T>) || null);
      req.onerror = () => resolve(null);
    });
    if (!entry) return null;
    if (Date.now() - entry.updatedAt > ttlMs) return null;
    return entry.data;
  } catch {
    return null;
  }
}

export async function setDiscoverCache<T>(key: string, data: T): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  try {
    const db = await openDb();
    const entry: DiscoverCacheEntry<T> = {
      key,
      updatedAt: Date.now(),
      data,
    };
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_DISCOVER, 'readwrite');
      tx.objectStore(STORE_DISCOVER).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function clearDiscoverCache(): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_DISCOVER, 'readwrite');
      tx.objectStore(STORE_DISCOVER).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function getTmdbCacheEntry(key: string): Promise<TmdbCacheEntry | null> {
  if (!isIndexedDbAvailable()) return null;
  try {
    const db = await openDb();
    return await new Promise<TmdbCacheEntry | null>((resolve) => {
      const tx = db.transaction(STORE_TMDB, 'readonly');
      const req = tx.objectStore(STORE_TMDB).get(key);
      req.onsuccess = () => resolve((req.result as TmdbCacheEntry) || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function setTmdbCacheEntry(entry: TmdbCacheEntry): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_TMDB, 'readwrite');
      tx.objectStore(STORE_TMDB).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}

export async function getTmdbCacheCount(): Promise<number> {
  if (!isIndexedDbAvailable()) return 0;
  try {
    const db = await openDb();
    return await new Promise<number>((resolve) => {
      const tx = db.transaction(STORE_TMDB, 'readonly');
      const req = tx.objectStore(STORE_TMDB).count();
      req.onsuccess = () => resolve(req.result || 0);
      req.onerror = () => resolve(0);
    });
  } catch {
    return 0;
  }
}

export async function clearTmdbCache(): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_TMDB, 'readwrite');
      tx.objectStore(STORE_TMDB).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}
