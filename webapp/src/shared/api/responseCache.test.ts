import { afterEach, describe, expect, it, vi } from 'vitest';
import viteConfig from '../../../vite.config.ts?raw';
import { QueryClient } from '@tanstack/react-query';
import { memoryOfflineStorage, offlineStorage, restoreSavedReads, setOfflineStorage } from '@/shared/lib/offline';
import { LEGACY_API_CACHE_NAME, dropLegacyApiCache, forgetCachedResponses } from './responseCache';

/**
 * #322: the service worker keeps no API answers — a slow server is waited for, never replaced by a day-old copy, and
 * without connection only the reads kept per user for the offline mode open (FT-129). A device that had the app before
 * still holds the worker's old cache: it is deleted at every start, and with «Выйти» or a lost session (FT-128).
 */

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the service worker (vite.config.ts)', () => {
  it('has no rule for API answers: neither the old cache nor a network-first fallback', () => {
    expect(viteConfig).not.toContain(`cacheName: '${LEGACY_API_CACHE_NAME}'`);
    expect(viteConfig).not.toContain("handler: 'NetworkFirst'");
    expect(viteConfig).not.toContain('networkTimeoutSeconds');
  });

  it('caches by rule only static files, never a path under /api/', () => {
    expect(viteConfig.match(/urlPattern:/g)).toHaveLength(1);
  });

  it('keeps only the hashed files of assets/, not sw.js or another file the app fetches (#429)', () => {
    const source = viteConfig.match(/sameOrigin && \/(.+)\/([a-z]*)\.test\(url\.pathname\)/);
    expect(source).not.toBeNull();
    const pattern = new RegExp(source![1], source![2]);

    expect(pattern.test('/webapp/assets/index-a1b2c3.js')).toBe(true);
    expect(pattern.test('/assets/manrope-latin-wght-normal-x1.woff2')).toBe(true);
    expect(pattern.test('/webapp/sw.js')).toBe(false);
    expect(pattern.test('/webapp/workbox-1a2b.js')).toBe(false);
    expect(pattern.test('/api/assets/a.js')).toBe(false);
  });
});

describe('the API cache an earlier version of the service worker left on the device', () => {
  it('is deleted', async () => {
    const remove = vi.fn(async () => true);
    vi.stubGlobal('caches', { delete: remove });

    await dropLegacyApiCache();

    expect(remove).toHaveBeenCalledWith('api-cache');
  });

  it('goes with «Выйти» and a lost session too: an old worker may have filled it again since the start', async () => {
    const remove = vi.fn(async () => true);
    vi.stubGlobal('caches', { delete: remove });

    await forgetCachedResponses();

    expect(remove).toHaveBeenCalledWith('api-cache');
  });

  it('without the Cache API, or with storage blocked, does nothing and does not fail', async () => {
    vi.stubGlobal('caches', undefined);
    await expect(dropLegacyApiCache()).resolves.toBeUndefined();
    await expect(forgetCachedResponses()).resolves.toBeUndefined();

    vi.stubGlobal('caches', { delete: vi.fn(async () => Promise.reject(new Error('SecurityError'))) });
    await expect(dropLegacyApiCache()).resolves.toBeUndefined();
    await expect(forgetCachedResponses()).resolves.toBeUndefined();
  });
});

/**
 * A stand-in for the browser's IndexedDB with workbox's expiration database in it, or without it (`rows` null). Calls
 * back the way the browser does: open, then the keys of the index, then the end of the transaction.
 */
function expirationDb(rows: { id: string; cacheName: string }[] | null) {
  const left = rows ? [...rows] : null;
  const abort = vi.fn();
  const closed = vi.fn();
  const later = (fn: () => void) => setTimeout(fn, 0);
  const idb = {
    open: vi.fn(() => {
      const request: Record<string, unknown> & { transaction?: unknown } = {};
      later(() => {
        if (!left) {
          request.transaction = { abort };
          (request.onupgradeneeded as () => void)();
          (request.onerror as () => void)();
          return;
        }
        request.result = {
          close: closed,
          objectStoreNames: { contains: (name: string) => name === 'cache-entries' },
          transaction: () => {
            const tx: Record<string, unknown> = {};
            const store = {
              delete: (id: string) => left.splice(left.findIndex((row) => row.id === id), 1),
              index: (name: string) => ({
                getAllKeys: (cacheName: string) => {
                  expect(name).toBe('cacheName');
                  const keys: Record<string, unknown> = {};
                  later(() => {
                    keys.result = left.filter((row) => row.cacheName === cacheName).map((row) => row.id);
                    (keys.onsuccess as () => void)();
                    later(() => (tx.oncomplete as () => void)());
                  });
                  return keys;
                },
              }),
            };
            tx.objectStore = () => store;
            return tx;
          },
        };
        (request.onsuccess as () => void)();
      });
      return request;
    }),
  };
  return { idb, left, abort, closed };
}

describe('the rows the old cache left in workbox-expiration (#429)', () => {
  it('are deleted with the cache, at the start and with «Выйти»: they hold the old addresses with words searched', async () => {
    vi.stubGlobal('caches', { delete: vi.fn(async () => true) });
    const rows = () => [
      { id: 'https://app/api/transactions?search=x|api-cache', cacheName: 'api-cache' },
      { id: 'https://app/assets/a.js|static-cache', cacheName: 'static-cache' },
      { id: 'https://app/api/accounts|api-cache', cacheName: 'api-cache' },
    ];

    const atStart = expirationDb(rows());
    vi.stubGlobal('indexedDB', atStart.idb);
    await dropLegacyApiCache();
    expect(atStart.idb.open).toHaveBeenCalledWith('workbox-expiration');
    expect(atStart.left!.map((row) => row.cacheName)).toEqual(['static-cache']);
    expect(atStart.closed).toHaveBeenCalled();

    const atSignOut = expirationDb(rows());
    vi.stubGlobal('indexedDB', atSignOut.idb);
    setOfflineStorage(memoryOfflineStorage());
    await forgetCachedResponses();
    expect(atSignOut.left!.map((row) => row.cacheName)).toEqual(['static-cache']);
  });

  it('when the database is not there, it is not created: an empty one would keep workbox from making its store', async () => {
    vi.stubGlobal('caches', undefined);
    const none = expirationDb(null);
    vi.stubGlobal('indexedDB', none.idb);

    await expect(dropLegacyApiCache()).resolves.toBeUndefined();
    expect(none.abort).toHaveBeenCalled();
  });

  it('without IndexedDB, or when it refuses to open, nothing fails', async () => {
    vi.stubGlobal('caches', undefined);
    vi.stubGlobal('indexedDB', undefined);
    await expect(dropLegacyApiCache()).resolves.toBeUndefined();

    vi.stubGlobal('indexedDB', { open: () => { throw new Error('SecurityError'); } });
    await expect(dropLegacyApiCache()).resolves.toBeUndefined();
  });
});

describe('the reads kept for the offline mode (FT-129)', () => {
  it('are forgotten with «Выйти» and a lost session, so the next account here never sees them', async () => {
    vi.stubGlobal('caches', undefined);
    setOfflineStorage(memoryOfflineStorage());
    await offlineStorage().putRead({ hash: 'a', userId: 'u1', queryKey: ['accounts', 'list', 'u1'], data: { totalMinor: 1 }, updatedAt: 1 });

    await forgetCachedResponses();
    const client = new QueryClient();
    await restoreSavedReads(client, 'u1');

    expect(client.getQueryData(['accounts', 'list', 'u1'])).toBeUndefined();
  });

  it('stay when only the old API cache is dropped: they are what opens the app without connection', async () => {
    vi.stubGlobal('caches', { delete: vi.fn(async () => true) });
    setOfflineStorage(memoryOfflineStorage());
    await offlineStorage().putRead({ hash: 'a', userId: 'u1', queryKey: ['accounts', 'list', 'u1'], data: { totalMinor: 1 }, updatedAt: 1 });

    await dropLegacyApiCache();

    expect(await offlineStorage().listReads('u1')).toHaveLength(1);
  });
});
