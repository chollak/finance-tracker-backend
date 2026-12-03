import { lazy, Suspense, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { showUndoToast } from '@/shared/lib/undo';
import type { RecordPeriod } from '../model/recordSheet';
import { closeRecordSheet, useRecordSheetStore } from '../model/recordSheetStore';
import { loadRecordSheet } from './loadRecordSheet';

/** The piece did not load (a bad connection on a fresh install): the sheet closes and says so, the screen stays. */
function RecordSheetUnloaded() {
  useEffect(() => {
    closeRecordSheet();
    showUndoToast({ kind: 'info', title: 'Не получилось открыть операцию', detail: 'Проверьте связь' });
  }, []);
  return null;
}

const RecordSheetSession = lazy(() =>
  loadRecordSheet().then(
    (module) => ({ default: module.RecordSheetSession }),
    () => ({ default: RecordSheetUnloaded }),
  )
);

/**
 * The record sheet (FT-115, TxnSheet.md): mount once on a screen that lists records. It shows the record
 * `openRecordSheet` or `openRecordCategory` named, and nothing otherwise. The sheet belongs to the screen it
 * was opened on: this one takes it, and one opened elsewhere is closed rather than shown here.
 *
 * `period` — the screen lists the records of these days only (a category of a month, FT-121): a record whose date
 * is moved out of them says so as the sheet closes, with «Отменить».
 */
export function RecordSheet({ period }: { period?: RecordPeriod } = {}) {
  const { pathname } = useLocation();
  const target = useRecordSheetStore((state) => state.target);
  const here = target !== null && (target.screen === undefined || target.screen === pathname);

  useEffect(() => {
    if (!target) return;
    if (target.screen === undefined) useRecordSheetStore.setState({ target: { ...target, screen: pathname } });
    else if (target.screen !== pathname) closeRecordSheet();
  }, [target, pathname]);

  if (!here) return null;
  // Until its code is in, nothing: the screen under it stays as it is, without a spinner
  return (
    <Suspense fallback={null}>
      <RecordSheetSession key={target.id} target={target} period={period} />
    </Suspense>
  );
}
