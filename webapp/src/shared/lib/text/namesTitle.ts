import { NBSP } from '../money';

/**
 * How many characters a toast's title holds in its two lines (Toast.md, #571). Measured with Manrope 800 14px in the
 * toast's column (#574): no title of 56 characters takes a third line even at 360px; at 390px the first to take one
 * was 65 long.
 */
export const TOAST_TITLE_BUDGET = 56;

/**
 * How far one short name may take the title instead of «и ещё 1» (#574): 60 characters never took a third line at
 * 375px and up.
 */
export const TOAST_TITLE_LIMIT = 60;

const ELLIPSIS = '…';

const more = (count: number) => (count > 0 ? ` и${NBSP}ещё${NBSP}${count}` : '');

function titleOf(prefix: string, names: readonly string[], shown: number): string {
  return `${prefix}${names.slice(0, shown).join(', ')}${more(names.length - shown)}`;
}

/**
 * The first `room` characters of a name and «…»: up to the last whole word when it is not too short, without a short
 * word («и», «в», «на») hanging before the «…» — «рождения и… и ещё 1» reads as a typo — nor a space or a comma.
 */
function cut(name: string, room: number): string {
  const head = name.slice(0, Math.max(room, 1));
  const wordEnd = name.charAt(head.length) === ' ' ? head.length : head.lastIndexOf(' ');
  const words = wordEnd > head.length / 2 ? head.slice(0, wordEnd).replace(/\s+\S{1,2}$/, '') : head;
  return `${words.replace(/[\s,.;:—-]+$/, '')}${ELLIPSIS}`;
}

/**
 * «Не записал: машина, наушники и ещё 3» — the names that fit the title's two lines, then how many more, so none is
 * lost to the ellipsis of the toast without a word (#571). One name at least: a long first one is cut here, so
 * «и ещё N» stays in sight; one short name left over is named rather than counted (#574).
 */
export function namesTitle(prefix: string, names: readonly string[]): string {
  const all = titleOf(prefix, names, names.length);
  if (all.length <= TOAST_TITLE_BUDGET) return all;
  let shown = 1;
  while (shown < names.length - 1 && titleOf(prefix, names, shown + 1).length <= TOAST_TITLE_BUDGET) shown += 1;
  const fitted = titleOf(prefix, names, shown);
  if (fitted.length > TOAST_TITLE_BUDGET) {
    const tail = more(names.length - 1);
    return `${prefix}${cut(names[0], TOAST_TITLE_BUDGET - prefix.length - tail.length - ELLIPSIS.length)}${tail}`;
  }
  return shown === names.length - 1 && all.length <= TOAST_TITLE_LIMIT ? all : fitted;
}
