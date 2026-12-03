import { NBSP } from '../money';

/**
 * How many characters a toast's title holds in its two lines (Toast.md, #571). Measured on about 3 000 real titles
 * of `namesTitle` with Manrope 800 14px in the toast's column (#574): up to 54 none takes a third line at 360, 375
 * or 390px; at 360px the first to take one were 55 and 56 long. The budget keeps two characters of that in reserve.
 */
export const TOAST_TITLE_BUDGET = 52;

/**
 * How far one short name may take the title instead of «и ещё 1» (#574): 54, the longest that took no third line
 * at 360px in the same measure.
 */
export const TOAST_TITLE_LIMIT = 54;

const ELLIPSIS = '…';

const more = (count: number) => (count > 0 ? ` и${NBSP}ещё${NBSP}${count}` : '');

function titleOf(prefix: string, names: readonly string[], shown: number): string {
  return `${prefix}${names.slice(0, shown).join(', ')}${more(names.length - shown)}`;
}

const isGap = (char: string | undefined) => char !== undefined && /\s/.test(char);

/** The whole characters of a name that take at most `room` places of a string: an emoji is never cut in half. */
function headOf(chars: readonly string[], room: number): string[] {
  const head: string[] = [];
  let length = 0;
  for (const char of chars) {
    if (length + char.length > room) break;
    head.push(char);
    length += char.length;
  }
  return head.length > 0 ? head : chars.slice(0, 1);
}

function lastGap(chars: readonly string[]): number {
  for (let at = chars.length - 1; at >= 0; at -= 1) if (isGap(chars[at])) return at;
  return -1;
}

/**
 * The first `room` characters of a name and «…»: up to the last whole word (a space or a no-break space ends one)
 * when it keeps at least half of the room, without a short word («и», «в», «на») hanging before the «…» —
 * «рождения и… и ещё 1» reads as a typo — nor a space or a comma.
 */
function cut(name: string, room: number): string {
  const chars = Array.from(name);
  const head = headOf(chars, room);
  const wordEnd = isGap(chars[head.length]) ? head.length : lastGap(head);
  const text = head.join('');
  const words = wordEnd > head.length / 2 ? head.slice(0, wordEnd).join('').replace(/\s+\S{1,2}$/u, '') : text;
  return `${words.replace(/[\s,.;:—-]+$/u, '')}${ELLIPSIS}`;
}

/**
 * «Не записал: машина, наушники и ещё 3» — the names that fit the title's two lines, then how many more, so none is
 * lost to the ellipsis of the toast without a word (#571). One name at least: a long first one is cut here, so
 * «и ещё N» stays in sight; one short name left over is named rather than counted when the whole title is within
 * the limit, before any name is cut (#574).
 */
export function namesTitle(prefix: string, names: readonly string[]): string {
  const all = titleOf(prefix, names, names.length);
  if (all.length <= TOAST_TITLE_BUDGET) return all;
  let shown = 1;
  while (shown < names.length - 1 && titleOf(prefix, names, shown + 1).length <= TOAST_TITLE_BUDGET) shown += 1;
  if (shown === names.length - 1 && all.length <= TOAST_TITLE_LIMIT) return all;
  const fitted = titleOf(prefix, names, shown);
  if (fitted.length <= TOAST_TITLE_BUDGET) return fitted;
  const tail = more(names.length - 1);
  return `${prefix}${cut(names[0], TOAST_TITLE_BUDGET - prefix.length - tail.length - ELLIPSIS.length)}${tail}`;
}
