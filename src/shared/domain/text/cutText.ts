const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * Text cut to `maxLength` UTF-16 units with «…» (#559). The length is in the units Telegram counts its 4096 in, but the
 * cut falls only between characters as the reader sees them: an emoji is never left as half of its pair, which
 * Telegram refuses, nor a joined emoji split. A text that fits stays whole.
 */
export function cutText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;

  let kept = '';
  for (const { segment } of graphemes.segment(text)) {
    if (kept.length + segment.length > maxLength - 1) break;
    kept += segment;
  }
  return `${kept.trim()}…`;
}
