/**
 * Where own money left and where it went, as a phrase about moving it names them (QA 2026-12-07): «перевёл 200к с
 * карты на наличные» — from «карты», to «наличные»; «снял 500к с Humo» — from «Humo»; «перевёл 500 000 на Humo» — to
 * «Humo». The words after «с/со/из» and after «на/в», up to the next preposition or number, at most two words; the
 * account they name is found by the account book (name, or «нал»/«карт» for the kind).
 */
export interface MovementEnds {
  from?: string;
  to?: string;
}

// A word: letters, digits, «-» inside (не «200к»: a number starts with a digit and is skipped below)
const WORD = '[\\p{L}][\\p{L}\\p{N}-]*';
const STOP = new Set(['с', 'со', 'из', 'на', 'в', 'во', 'за', 'и', 'для', 'через', 'по', 'от', 'к', 'сум', 'сумов', 'тыс', 'млн']);

function phraseAfter(text: string, prepositions: string[]): string | undefined {
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${prepositions.join('|')})\\s+((?:${WORD})(?:\\s+${WORD})?)`, 'iu');
  const match = pattern.exec(text);
  if (!match) return undefined;
  const words = match[1].split(/\s+/);
  const kept: string[] = [];
  for (const word of words) {
    if (STOP.has(word.toLowerCase())) break;
    kept.push(word);
  }
  return kept.length > 0 ? kept.join(' ') : undefined;
}

export function movementEnds(text: string): MovementEnds {
  const ends: MovementEnds = {};
  const from = phraseAfter(text, ['с', 'со', 'из']);
  const to = phraseAfter(text, ['на', 'в', 'во']);
  if (from) ends.from = from;
  if (to) ends.to = to;
  return ends;
}
