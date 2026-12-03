import { lazy, Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { X } from 'lucide-react';
import { reloadHere } from '@/shared/lib/navigation/reload';
import { useIsOffline } from '@/shared/lib/offline';
import { useUndoToastStore } from '@/shared/lib/undo';
import { Button } from '@/shared/ui/pastel';
import type { RecordPeriod } from '../model/recordSheet';
import { closeRecordSheet, useRecordSheetStore, type RecordSheetTarget } from '../model/recordSheetStore';
import { loadedRecordSheet, loadRecordSheet } from './loadRecordSheet';
import { RecordLoading } from './RecordLoading';

type SessionProps = { target: RecordSheetTarget; period?: RecordPeriod; quiet?: boolean };

/**
 * The sheet's shape while its code is not in (a cold start without the worker's copy), or when it did not load. Drawn
 * without `Sheet`, whose dialog would bring Radix into the entry chunk (+12 kB gzip on every start) for a moment that
 * comes rarely. It keeps what the user meets there: the scrim and Escape close it, a round «Закрыть» where the record's
 * own stands (the header row as tall as «Расход / Доход»), the height limit, the toasts moved out of its way.
 */
function RecordSheetShell({ children }: { children: ReactNode }) {
  const sheetOpened = useUndoToastStore((state) => state.sheetOpened);
  const sheetClosed = useUndoToastStore((state) => state.sheetClosed);
  const close = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    sheetOpened();
    close.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeRecordSheet();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      sheetClosed();
    };
  }, [sheetOpened, sheetClosed]);

  return (
    <>
      <div data-pastel="" aria-hidden="true" className="fixed inset-0 z-50 bg-scrim animate-fade-in" onClick={closeRecordSheet} />
      <div
        data-pastel=""
        role="dialog"
        aria-modal="true"
        aria-label="Операция"
        className="fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[calc(100dvh-64px)] w-full max-w-md flex-col rounded-t-hero bg-sheet text-ink animate-slide-in-up"
      >
        <div className="flex shrink-0 flex-col gap-3 px-4 pt-2">
          <span aria-hidden="true" className="mx-auto h-[5px] w-9 rounded-pill bg-grabber" />
          <div className="flex h-12 items-center justify-between gap-3">
            <p className="type-section min-w-0">Операция</p>
            <button
              ref={close}
              type="button"
              aria-label="Закрыть"
              onClick={closeRecordSheet}
              className="flex size-touch shrink-0 items-center justify-center rounded-pill bg-sheet-card text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
            >
              <X aria-hidden="true" className="size-[18px]" strokeWidth={2} />
            </button>
          </div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-4 pb-6 pt-3">{children}</div>
      </div>
    </>
  );
}

function RecordSheetPending() {
  return (
    <RecordSheetShell>
      <RecordLoading />
    </RecordSheetShell>
  );
}

/**
 * The sheet's code did not load. The cause is not always the connection: a piece the sheet's piece imports may have
 * failed, and a browser keeps a failed module until the app is loaded again, so asking for it again would not help.
 * As for a screen whose code did not load (#240), the way out is «Обновить»; the connection is named only when there
 * is none.
 */
function RecordSheetUnloaded() {
  const offline = useIsOffline();
  return (
    <RecordSheetShell>
      <p className="rounded-card bg-sheet-card p-5 text-[14px] font-medium leading-[1.45] text-ink-muted">
        {offline
          ? 'Нет связи — операция не загрузилась. Когда связь вернётся, нажмите «Обновить».'
          : 'Операция не открылась. Записи на месте. Нажмите «Обновить» — обычно это помогает.'}
      </p>
      <Button onClick={() => reloadHere()}>Обновить</Button>
    </RecordSheetShell>
  );
}

/**
 * The sheet's code as a lazy component. `lazy` keeps its first answer for good, so a failed load would stay for every
 * record until the app is loaded again (the review of #607): on a failure this one shows `RecordSheetUnloaded` once and
 * is replaced by a fresh one, and the next record opened asks for the piece again — that helps where the browser did
 * not keep the failure.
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
 * One opened record. How it is drawn is chosen once, when it opens, so a later render never swaps the component (and
 * the typed amount with it): when the piece is in, the session itself — no skeleton, the sheet slides in once; until
 * then the lazy one with the skeleton first, and the sheet takes the skeleton's place without sliding in again.
 */
function RecordSheetSlot({ target, period }: Omit<SessionProps, 'quiet'>) {
  const [Loaded] = useState(() => loadedRecordSheet()?.RecordSheetSession ?? null);
  const [Lazy] = useState(() => RecordSheetSession);

  if (Loaded) return <Loaded target={target} period={period} />;
  return (
    <Suspense fallback={<RecordSheetPending />}>
      <Lazy target={target} period={period} quiet />
    </Suspense>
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
  return <RecordSheetSlot key={target.id} target={target} period={period} />;
}
