/**
 * Text cut to `maxLength` UTF-16 units with «…» (#559). The length is in the units Telegram counts its 4096 in, but the
 * cut falls only between code points (`Array.from`): an emoji is never left as half of its pair, which Telegram
 * refuses. A joined emoji cut in its middle keeps its whole first emoji, without the dangling joiner. A text that fits
 * stays whole.
 */
export function cutText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;

  let kept = '';
  for (const codePoint of Array.from(text)) {
    if (kept.length + codePoint.length > maxLength - 1) break;
    kept += codePoint;
  }
  return `${kept.replace(/‍+$/, '').trim()}…`;
}
