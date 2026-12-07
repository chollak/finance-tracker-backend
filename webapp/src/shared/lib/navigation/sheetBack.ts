import { useSyncExternalStore } from 'react';

/**
 * The open bottom sheets, newest last, for Telegram's BackButton (and Android's back, which Telegram turns into it):
 * a press closes the top sheet instead of leaving the screen under it or, on Home, closing the Mini App.
 * `Sheet` registers itself while open; the app shell reads the top one.
 */
type Close = () => void;

let stack: ReadonlyArray<{ close: Close }> = [];
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

/** Registers an open sheet; the returned function takes it off, whatever is above it. */
export function openSheetForBack(close: Close): () => void {
  const entry = { close };
  stack = [...stack, entry];
  emit();
  return () => {
    stack = stack.filter((item) => item !== entry);
    emit();
  };
}

/** Closes the top sheet, through the stable function the store hands out. */
function closeTop() {
  stack[stack.length - 1]?.close();
}

/** What the BackButton should do about sheets: close the top one, or nothing while none is open. */
export function topSheetClose(): Close | null {
  return stack.length > 0 ? closeTop : null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTopSheetClose(): Close | null {
  return useSyncExternalStore(subscribe, topSheetClose, () => null);
}
