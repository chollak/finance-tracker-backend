type RecordSheetModule = typeof import('./RecordSheetSession');

let loaded: RecordSheetModule | null = null;

/**
 * The code of an open record (#378): the sheet, its pickers, the calendar and the keypad — a sixth of what Home loads,
 * and Home's first paint shows none of it. `RecordSheet` loads it when a record is first opened; the load ahead after
 * Home (`PrefetchScreensAfterHome`) asks for the same piece once Home is idle.
 */
export const loadRecordSheet = (): Promise<RecordSheetModule> =>
  import('./RecordSheetSession').then((module) => {
    loaded = module;
    return module;
  });

/**
 * The piece once it is in, `null` until then. A record opened after that renders it directly: `lazy` would suspend
 * even on a module that is in, and React shows its fallback for at least 300 ms (the third review of #607).
 */
export const loadedRecordSheet = (): RecordSheetModule | null => loaded;
