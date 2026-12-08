import { useEffect, useState, useSyncExternalStore } from 'react';
import { addToHomeScreen, canOfferHomeScreen, checkHomeScreen, onHomeScreenAdded, type HomeScreenStatus } from '@/shared/lib/telegram';

/** «Не сейчас» on Home's offer, remembered on this device: the offer comes once. */
const CLOSED_KEY = 'kapelka-home-screen-offer-closed';
/** Home offers the icon once the user has this many records: Kapelka is in use, not just tried. */
export const OFFER_AFTER_RECORDS = 3;

const listeners = new Set<() => void>();
let closedInSession = false;
function readClosed(): boolean {
  try {
    return localStorage.getItem(CLOSED_KEY) === '1';
  } catch {
    return false;
  }
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Home's offer will not come again. */
export function closeHomeScreenOffer(): void {
  try {
    localStorage.setItem(CLOSED_KEY, '1');
  } catch {
    // private mode: closed for this session only
    closedInSession = true;
  }
  for (const listener of listeners) listener();
}

/**
 * Whether Kapelka's icon can go on the home screen (#836): Telegram 8.0 on a phone that supports it, the icon not
 * there yet. `added` after Telegram says it was added, so the offer goes at once.
 */
export function useHomeScreenStatus(): { status: HomeScreenStatus | null; add: () => void } {
  const [status, setStatus] = useState<HomeScreenStatus | null>(null);
  useEffect(() => {
    let alive = true;
    void checkHomeScreen().then((checked) => {
      if (alive) setStatus(checked);
    });
    const stop = onHomeScreenAdded(() => setStatus('added'));
    return () => {
      alive = false;
      stop();
    };
  }, []);
  return { status, add: addToHomeScreen };
}

/** Home's quiet offer: the icon can be added, the user has `OFFER_AFTER_RECORDS` records, and did not close it. */
export function useHomeScreenOffer(recordCount: number): { show: boolean; add: () => void; close: () => void } {
  const { status, add } = useHomeScreenStatus();
  const closed = useSyncExternalStore(subscribe, () => closedInSession || readClosed(), () => true);
  const show = status !== null && canOfferHomeScreen(status) && recordCount >= OFFER_AFTER_RECORDS && !closed;
  return {
    show,
    add: () => {
      add();
      closeHomeScreenOffer();
    },
    close: closeHomeScreenOffer,
  };
}
