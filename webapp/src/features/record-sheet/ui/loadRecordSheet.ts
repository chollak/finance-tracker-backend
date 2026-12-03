import { retryingImport } from '@/shared/lib/retryImport';

/**
 * The code of an open record (#378): the sheet, its pickers, the calendar and the keypad — a sixth of what Home loads,
 * and Home's first paint shows none of it. `RecordSheet` loads it when a record is first opened; the load ahead after
 * Home (`PrefetchScreensAfterHome`) asks for the same piece once Home is idle. A failed load is not kept: the next call
 * asks for the piece again, under a new URL where the browser keeps the failure (`retryingImport`).
 */
export const loadRecordSheet = retryingImport(() => import('./RecordSheetSession'));
