let loaded = false;

/**
 * The code of an open record (#378): the sheet, its pickers, the calendar and the keypad — a sixth of what Home loads,
 * and Home's first paint shows none of it. `RecordSheet` loads it when a record is first opened; the load ahead after
 * Home (`PrefetchScreensAfterHome`) asks for the same piece once Home is idle.
 */
export const loadRecordSheet = () =>
  import('./RecordSheetSession').then((module) => {
    loaded = true;
    return module;
  });

/** Whether the piece is in: until it is, an opened record shows the sheet's skeleton first. */
export const recordSheetLoaded = (): boolean => loaded;
