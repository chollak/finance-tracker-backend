import { readFileSync } from 'fs';
import { join } from 'path';
import { cutText } from '../src/shared/domain/text/cutText';

/**
 * #559: the quote «Расслышал», a note and an item name are cut with «…». Cut by UTF-16 units, an emoji at the border
 * left half of its pair (`\ud83d`), and Telegram refused the whole message — after the records were written.
 */

// A high surrogate without its low one after it, or a low one without its high one before it
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const SMILE = '😀';
const FAMILY = '👨‍👩‍👧';
const FLAG = '🇺🇿';
// A regional indicator (the half of a flag) Telegram draws as a letter in a box
const INDICATOR = /[\u{1F1E6}-\u{1F1FF}]/u;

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

  // #562: a flag is two regional indicators; cut between them, the first one is drawn as a letter in a box
  it('does not leave half of a flag whose second indicator crosses the border', () => {
    // UTF-16: 36 letters, the flag at units 36–39 (two indicators of two units each); 39 units before «…»
    const cut = cutText(`${'а'.repeat(36)}${FLAG}${'б'.repeat(20)}`, 40);
    expect(cut).not.toMatch(INDICATOR);
    expect(cut).toBe(`${'а'.repeat(36)}…`);
  });

  it('keeps a whole flag, and flags in a row are counted by pairs', () => {
    expect(cutText(`${'а'.repeat(35)}${FLAG}${'б'.repeat(20)}`, 40)).toBe(`${'а'.repeat(35)}${FLAG}…`);
    // Three flags: 12 units; at 10 units before «…» two whole flags are kept, not two and a half
    expect(cutText(`${FLAG}${FLAG}${FLAG}${'б'.repeat(20)}`, 11)).toBe(`${FLAG}${FLAG}…`);
    // Three flags: 12 units; at 8 units before «…» exactly two whole flags fit — an even run, nothing to drop
    expect(cutText(`${FLAG}${FLAG}${FLAG}${'б'.repeat(3)}`, 9)).toBe(`${FLAG}${FLAG}…`);
    // A lone indicator the text itself had is not the cut's doing: kept
    expect(cutText(`${'а'.repeat(37)}\u{1F1FA}${'б'.repeat(20)}`, 40)).toBe(`${'а'.repeat(37)}\u{1F1FA}…`);
  });

  // #562: the joiner is written in the source as an escape; the character itself is invisible in an editor and in a diff
  it('has no invisible zero-width joiner in its source', () => {
    const source = readFileSync(join(__dirname, '../src/shared/domain/text/cutText.ts'), 'utf8');
    expect(source).not.toContain('\u200D');
    expect(source).toContain('\\u200D');
  });

  it('trims the spaces before «…»', () => {
    expect(cutText(`${'а'.repeat(38)} ${'б'.repeat(20)}`, 40)).toBe(`${'а'.repeat(38)}…`);
  });
});
