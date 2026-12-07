import { forgetSavedReads } from '@/shared/lib/offline/savedReads';

/**
 * Until #322 the service worker kept API answers in this cache for a day and answered from it after 10 seconds without
 * the server, so a slow answer was replaced by an old copy shown as fresh. The worker has no rule for `/api/` any more
 * (`vite.config.ts`), but workbox deletes only its own outdated precaches — a device that had the app keeps this one
 * until it is deleted by name.
 */
export const LEGACY_API_CACHE_NAME = 'api-cache';

/**
 * Where workbox's expiration plugin keeps when each cached answer was put (`workbox-expiration`, store
 * `cache-entries`, index `cacheName`). Deleting the cache leaves its rows here — the addresses of the old answers with
 * their query strings, words searched in the history among them (#429) — so they are deleted by the cache's name. The
 * rows of `static-cache` stay: the worker still uses them.
 */
export const WORKBOX_EXPIRATION_DB = 'workbox-expiration';
const EXPIRATION_STORE = 'cache-entries';

/**
 * Deletes the old cache's rows of the expiration database. Opened without a version, so an existing database is not
 * upgraded; a database that is not there is not created either (the upgrade is aborted) — an empty one would keep
 * workbox from ever making its store. Never fails.
 */
function dropLegacyExpirationRows(): Promise<void> {
  if (typeof indexedDB === 'undefined') return Promise.resolve();
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(WORKBOX_EXPIRATION_DB);
    } catch {
      resolve();
      return;
    }
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
    request.onsuccess = () => {
      const db = request.result;
      const done = () => {
        db.close();
        resolve();
      };
      try {
        if (!db.objectStoreNames.contains(EXPIRATION_STORE)) {
          done();
          return;
        }
        const tx = db.transaction(EXPIRATION_STORE, 'readwrite');
        const store = tx.objectStore(EXPIRATION_STORE);
        const keys = store.index('cacheName').getAllKeys(LEGACY_API_CACHE_NAME);
        keys.onsuccess = () => {
          for (const key of keys.result) store.delete(key);
        };
        tx.oncomplete = done;
        tx.onerror = done;
        tx.onabort = done;
      } catch {
        done();
      }
    };
  });
}

/**
 * Deletes what an earlier service worker kept of the API (#322). Called at every start, not once: on the first open
 * after the update the old worker still controls the page and may fill the cache again before the new one takes over.
 * Its rows in workbox's expiration database go with it (#429). The reads kept for the offline mode stay. Never fails:
 * without the Cache API or IndexedDB (or with storage blocked) there is nothing to delete.
 */
export async function dropLegacyApiCache(): Promise<void> {
  if (typeof caches !== 'undefined') {
    try {
      await caches.delete(LEGACY_API_CACHE_NAME);
    } catch {
      // Storage blocked: nothing kept to delete
    }
  }
  await dropLegacyExpirationRows();
}

/**
 * Forgets the API answers kept on the device: the reads saved per user for the offline mode (FT-129) and, while an
 * earlier service worker may still be around, its cache. After «Выйти» or a lost session (FT-128) the next account in
 * this browser must find nothing of the last one's. Never fails.
 */
export async function forgetCachedResponses(): Promise<void> {
  await forgetSavedReads();
  await dropLegacyApiCache();
}
