// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadRecordSheet } from '@/features/record-sheet';
import { pageLoaders, SCREENS_AFTER_HOME } from './pageLoaders';
import { LOADS_AFTER_HOME } from './screenPrefetch';

/**
 * #378, the review of #607: what loads after Home and in which order. The record sheet comes first — Home opens it from
 * a recent record — and its failure does not cost the screens their load ahead: the sheet tries again on every open.
 */

vi.mock('@/features/record-sheet', () => ({ loadRecordSheet: vi.fn() }));
vi.mock('./pageLoaders', async (original) => {
  const real = await original<typeof import('./pageLoaders')>();
  const loaders = Object.fromEntries(Object.keys(real.pageLoaders).map((key) => [key, vi.fn(async () => ({}))]));
  return { ...real, pageLoaders: loaders };
});

beforeEach(() => {
  vi.mocked(loadRecordSheet).mockReset();
});

describe('the loads after Home', () => {
  it('start with the record sheet, then the screens Home leads to, in their order', async () => {
    vi.mocked(loadRecordSheet).mockResolvedValue({} as never);

    for (const load of LOADS_AFTER_HOME) await load();

    expect(LOADS_AFTER_HOME).toHaveLength(SCREENS_AFTER_HOME.length + 1);
    expect(loadRecordSheet).toHaveBeenCalledTimes(1);
    const sheetAt = vi.mocked(loadRecordSheet).mock.invocationCallOrder[0];
    for (const key of SCREENS_AFTER_HOME) {
      expect(vi.mocked(pageLoaders[key]).mock.invocationCallOrder[0]).toBeGreaterThan(sheetAt);
    }
  });

  it('a record sheet that did not load does not end the turn', async () => {
    vi.mocked(loadRecordSheet).mockRejectedValue(new TypeError('Failed to fetch dynamically imported module'));

    await expect(LOADS_AFTER_HOME[0]()).resolves.toBeUndefined();
  });
});
