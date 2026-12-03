// A regional indicator: a flag is two of them, one alone is drawn as a letter in a box
const REGIONAL_INDICATOR = /^[\uD83C][\uDDE6-\uDDFF]$/;
// Zero-width joiners at the end: written as an escape, the character itself is invisible in an editor (#562)
const TRAILING_JOINERS = /\u200D+$/;

function isRegionalIndicator(codePoint: string | undefined): boolean {
  return codePoint !== undefined && REGIONAL_INDICATOR.test(codePoint);
}

/** How many regional indicators the kept code points end with. */
function trailingIndicators(codePoints: string[]): number {
  let count = 0;
  while (count < codePoints.length && isRegionalIndicator(codePoints[codePoints.length - 1 - count])) count += 1;
  return count;
}

/**
 * Text cut to `maxLength` UTF-16 units with «…» (#559). The length is in the units Telegram counts its 4096 in, but the
 * cut falls only between code points (`Array.from`): an emoji is never left as half of its pair, which Telegram
 * refuses. A joined emoji cut in its middle keeps its whole first emoji, without the dangling joiner. A flag cut
 * between its two regional indicators loses the first one too (#562): the pairs are counted from the start of their
 * run, without `Intl.Segmenter`, which the server's es2016 target does not have. A text that fits stays whole.
 */
export function cutText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;

  const codePoints = Array.from(text);
  const kept: string[] = [];
  let keptLength = 0;
  for (const codePoint of codePoints) {
    if (keptLength + codePoint.length > maxLength - 1) break;
    kept.push(codePoint);
    keptLength += codePoint.length;
  }

  // The cut split a pair: an odd run of indicators kept, and the next code point of the text is an indicator too
  const splitFlag = trailingIndicators(kept) % 2 === 1 && isRegionalIndicator(codePoints[kept.length]);
  const whole = splitFlag ? kept.slice(0, -1) : kept;
  return `${whole.join('').replace(TRAILING_JOINERS, '').trim()}…`;
}
