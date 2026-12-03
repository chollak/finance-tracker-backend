import { cutText } from '../src/shared/domain/text/cutText';

/**
 * #559: the quote «Расслышал», a note and an item name are cut with «…». Cut by UTF-16 units, an emoji at the border
 * left half of its pair (`\ud83d`), and Telegram refused the whole message — after the records were written.
 */

// A high surrogate without its low one after it, or a low one without its high one before it
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const SMILE = '😀';
const FAMILY = '👨‍👩‍👧';

describe('cutText (#559)', () => {
  it('keeps a text that fits whole', () => {
    expect(cutText('такси', 40)).toBe('такси');
    expect(cutText('а'.repeat(40), 40)).toBe('а'.repeat(40));
  });

  it('cuts a longer text with «…» and stays within the length', () => {
    const cut = cutText('а'.repeat(50), 40);
    expect(cut).toBe(`${'а'.repeat(39)}…`);
    expect(cut.length).toBe(40);
  });

  it('does not leave half of an emoji whose pair crosses the border', () => {
    // UTF-16: 38 letters, the emoji at units 38–39; a cut at 39 units took its first half
    const cut = cutText(`${'а'.repeat(38)}${SMILE}${'б'.repeat(20)}`, 40);
    expect(cut).not.toMatch(LONE_SURROGATE);
    expect(cut).toBe(`${'а'.repeat(38)}…`);
  });

  it('keeps an emoji that fits before «…»', () => {
    const cut = cutText(`${'а'.repeat(37)}${SMILE}${'б'.repeat(20)}`, 40);
    expect(cut).toBe(`${'а'.repeat(37)}${SMILE}…`);
    expect(cut.length).toBe(40);
  });

  it('a joined emoji cut in its middle keeps its first emoji whole, without the dangling joiner', () => {
    const cut = cutText(`${'а'.repeat(35)}${FAMILY}${'б'.repeat(20)}`, 40);
    expect(cut).not.toMatch(LONE_SURROGATE);
    expect(cut).toBe(`${'а'.repeat(35)}👨…`);
  });

  it('trims the spaces before «…»', () => {
    expect(cutText(`${'а'.repeat(38)} ${'б'.repeat(20)}`, 40)).toBe(`${'а'.repeat(38)}…`);
  });
});
