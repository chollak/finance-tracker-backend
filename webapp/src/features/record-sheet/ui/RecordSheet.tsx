import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { useLocation } from 'react-router-dom';
import { showUndoToast } from '@/shared/lib/undo';
import type { RecordPeriod } from '../model/recordSheet';
import { closeRecordSheet, useRecordSheetStore, type RecordSheetTarget } from '../model/recordSheetStore';
import { loadRecordSheet } from './loadRecordSheet';
import { RecordLoading } from './RecordLoading';

type SessionProps = { target: RecordSheetTarget; period?: RecordPeriod };

/** The piece did not load (a bad connection on a fresh install): the sheet closes and says so, the screen stays. */
function RecordSheetUnloaded() {
  useEffect(() => {
    closeRecordSheet();
    showUndoToast({ kind: 'info', title: 'Не получилось открыть операцию', detail: 'Проверьте связь' });
  }, []);
  return null;
}

/**
 * The sheet's code as a lazy component. `lazy` keeps its first answer for good, so a failed load would close every
 * record until the app is loaded again (the review of #607): on a failure this one shows `RecordSheetUnloaded` once
 * and is replaced by a fresh one, and the next record opened tries the piece again.
 */
function lazySession(): ComponentType<SessionProps> {
  return lazy(() =>
    loadRecordSheet().then(
      (module) => ({ default: module.RecordSheetSession }),
      () => {
        RecordSheetSession = lazySession();
        return { default: RecordSheetUnloaded };
      }
    )
  );
}

let RecordSheetSession = lazySession();

/**
 * Until the sheet's code is in (a cold start without the worker's copy): the sheet's shape with its skeleton. Drawn
 * without `Sheet`, whose dialog would bring Radix into the entry chunk (+12 kB gzip on every start) for a moment that
 * comes rarely; a tap on the scrim closes it, as it closes the sheet.
 */
function RecordSheetPending() {
  return (
    <>
      <div data-pastel="" aria-hidden="true" className="fixed inset-0 z-50 bg-scrim animate-fade-in" onClick={closeRecordSheet} />
      <div
        data-pastel=""
        role="dialog"
        aria-modal="true"
        aria-label="Операция"
        className="fixed inset-x-0 bottom-0 z-50 mx-auto flex w-full max-w-md flex-col rounded-t-hero bg-sheet text-ink animate-slide-in-up"
      >
        <div className="flex flex-col gap-3 px-4 pt-2">
          <span aria-hidden="true" className="mx-auto h-[5px] w-9 rounded-pill bg-grabber" />
          <p className="type-section">Операция</p>
        </div>
        <div className="flex flex-col gap-3 px-4 pb-6 pt-3">
          <RecordLoading />
        </div>
      </div>
    </>
  );
}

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
  const Session = RecordSheetSession;
  return (
    <Suspense fallback={<RecordSheetPending />}>
      <Session key={target.id} target={target} period={period} />
    </Suspense>
  );
}
