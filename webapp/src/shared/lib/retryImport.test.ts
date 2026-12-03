import { describe, expect, it, vi } from 'vitest';
import { failedChunkUrl, retryingImport } from './retryImport';

/**
 * #378, the review of #607: Chrome keeps a failed `import()` and answers the same URL with the same error without asking
 * the network, so the record sheet could not open until the app was loaded again. The next attempt asks under a new URL.
 */

const CHROME = new TypeError('Failed to fetch dynamically imported module: http://localhost:3100/assets/RecordSheetSession-ab12.js');
const SAFARI = new TypeError('Importing a module script failed.');

describe('failedChunkUrl', () => {
  it('reads the URL Chrome and Firefox name', () => {
    expect(failedChunkUrl(CHROME)).toBe('http://localhost:3100/assets/RecordSheetSession-ab12.js');
    expect(failedChunkUrl(new TypeError('error loading dynamically imported module: https://x.test/assets/a-1.js'))).toBe(
      'https://x.test/assets/a-1.js'
    );
  });

  it('is null where the error names none', () => {
    expect(failedChunkUrl(SAFARI)).toBeNull();
  });
});

describe('retryingImport', () => {
  it('after a failure asks for the piece under a new URL each time, and keeps the one that loaded', async () => {
    const load = vi.fn().mockRejectedValue(CHROME);
    const fromUrl = vi.fn().mockRejectedValueOnce(CHROME).mockResolvedValue({ piece: true });
    const loadPiece = retryingImport(load, fromUrl);

    await expect(loadPiece()).rejects.toBe(CHROME);
    await expect(loadPiece()).rejects.toBe(CHROME);
    await expect(loadPiece()).resolves.toEqual({ piece: true });
    await loadPiece();

    expect(load).toHaveBeenCalledTimes(1);
    expect(fromUrl.mock.calls.map(([url]) => url)).toEqual([
      'http://localhost:3100/assets/RecordSheetSession-ab12.js?retry=1',
      'http://localhost:3100/assets/RecordSheetSession-ab12.js?retry=2',
    ]);
  });

  it('without a URL in the error tries the same load again', async () => {
    const load = vi.fn().mockRejectedValueOnce(SAFARI).mockResolvedValue({ piece: true });
    const fromUrl = vi.fn();
    const loadPiece = retryingImport(load, fromUrl);

    await expect(loadPiece()).rejects.toBe(SAFARI);
    await expect(loadPiece()).resolves.toEqual({ piece: true });

    expect(load).toHaveBeenCalledTimes(2);
    expect(fromUrl).not.toHaveBeenCalled();
  });

  it('calls made while a load is on its way wait for that one', async () => {
    const load = vi.fn().mockResolvedValue({ piece: true });
    const loadPiece = retryingImport(load);

    await Promise.all([loadPiece(), loadPiece()]);

    expect(load).toHaveBeenCalledTimes(1);
  });
});
