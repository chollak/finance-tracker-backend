import { conservativeKeywordPattern } from '../../../shared/domain/semantics/semanticKeywords';
import { readWrittenNumber, writtenNumbersIn } from './writtenNumber';

/**
 * The amounts a phrase spells out — «25к», «3.5 млн», «1234 сум» — read by the text fast paths to pick the amount and
 * by the record writer to check the AI's amount against the text.
 */

const CURRENCY_WORD_ALTERNATIVES = ['сум', 'sum', 'uzs'];
export const CURRENCY_WORDS_PATTERN = conservativeKeywordPattern(CURRENCY_WORD_ALTERNATIVES, 'giu');

/*
 * One dictionary of currency words for the whole capture path (#520): the phrase's amounts, the check of the AI's
 * answer against them, the bare-number rule («кофе 45» is 45 000), the AI's amount string, the answer to «Сколько?»
 * and the payment hints all read it, so a form known in one place is known in all. Each entry is one whole word.
 */
// Сум in the forms a person or Whisper writes: «сум», «сумов», «в сумах», «сўм», «so'm» — not «сумма», «сумка», nor
// «сума», «суму», «сумы»: those are «сумма» misspelt more often than сум («на суму 60», #523)
export const SUM_WORDS = ['сум(?:ов|ам|ами|ах)?', 'сўм(?:а|ов)?', "so['’ʻ`]?m", 'sum', 'uzs'];
// The Russian cases: «долларов», «в долларах», «баксами»
const RUSSIAN_DOLLAR_ENDINGS = '(?:а|у|ом|е|ы|ам|ами|ах|ов)';
// «долларовый», «долларовой картой»
const RUSSIAN_DOLLAR_ADJECTIVE_ENDINGS = 'ов(?:ый|ая|ое|ые|ого|ой|ому|ую|ым|ом|ых|ыми)';
// The Uzbek endings, each part optional and in this order: plural, possessive, case — «долларга», «долларларни»,
// «долларимни», «dollarlardan», «dollaringiz» (#534)
const UZBEK_CYRILLIC_DOLLAR_ENDINGS = '(?:лар)?(?:и|им|инг|имиз|ингиз)?(?:га|да|дан|ни|нинг)?';
const UZBEK_LATIN_DOLLAR_ENDINGS = '(?:lar)?(?:i|im|ing|imiz|ingiz)?(?:ga|da|dan|ni|ning)?';
// The Uzbek endings of «карта», each part optional and in this order: plural, possessive, case — «картадан»,
// «картасидан», «kartasi», «картамдан», «карталаримдан», «картадаги» (#551). The possessive follows the vowel of
// «карта» (-си, -м) but the consonant of «-лар» (-и, -им), as in the dollar's endings
const UZBEK_CYRILLIC_CARD_ENDINGS =
  '(?:лар(?:и|им|инг|имиз|ингиз)?|си|м|миз|нг|нгиз)?(?:га|да|даги|дан|ни|нинг)?';
const UZBEK_LATIN_CARD_ENDINGS = '(?:lar(?:i|im|ing|imiz|ingiz)?|si|m|miz|ng|ngiz)?(?:ga|da|dagi|dan|ni|ning)?';
/**
 * The word «карта» itself, in its forms only — «картой», «карточкой», «карточного», «картадан», «kartasi», «kartoy» —
 * so «картошка», «картина», «картон», «karting» are no card.
 */
const CARD_NOUN_WORDS = [
  'карт(?:ы|е|у|ой|ою|ам|ами|ах)', `карта${UZBEK_CYRILLIC_CARD_ENDINGS}`, 'карточ[кн]\\p{L}*',
  'kart(?:y|e|u|oy|oj|oyu|ami|akh|ax)', `karta${UZBEK_LATIN_CARD_ENDINGS}`, 'kartoch[kn]\\p{L}*',
];
/**
 * A card: the word and the cards' names, «uzcard», «humo». The payment hints read it (#551).
 */
export const CARD_WORDS = [...CARD_NOUN_WORDS, 'uzcard', 'узкард\\p{L}*', 'humo', 'хумо', 'card'];
// A card or an account: «картой», «карты», «kartadan», «счёта». Not a card's name: Humo and Uzcard are сум cards, so
// «10 доллар humo» is 10 dollars paid by Humo, not a dollar card (#551)
const ACCOUNT_NOUN = `(?:${[...CARD_NOUN_WORDS, 'сч[её]т\\p{L}*'].join('|')})`;
// A card or an account right after a word: «… картой», «… kartasi bilan»
const ACCOUNT_FOLLOWS = `(?![\\p{L}\\p{N}_])(?=\\s+${ACCOUNT_NOUN}(?![\\p{L}\\p{N}_]))`;
// «dollar kartadan», «доллар карта билан»: the Uzbek way of saying a dollar card, the bare word before the card (#546)
const DOLLAR_BEFORE_CARD = `(?:dollar|долл[ао]р)${ACCOUNT_FOLLOWS}`;

// The currency word itself, «доллары», «баксов», «dollarga», «долларлардан»: the unit of an amount too — «60 долларов»,
// «5 dollarga», «20 бакслар», «10 долл.» (#514, #539). The forms only, so «Долли», «доллс», «dollarama», «баксик» are
// names, not dollars (#534). «доллор» is the common misspelling of «доллар». The bare word before a card is no unit.
const DOLLAR_UNIT_WORDS = [
  `(?!${DOLLAR_BEFORE_CARD})долл[ао]р(?:${RUSSIAN_DOLLAR_ENDINGS}|${UZBEK_CYRILLIC_DOLLAR_ENDINGS})`,
  'долл',
  'usd',
  `бакс(?:${RUSSIAN_DOLLAR_ENDINGS}|${UZBEK_CYRILLIC_DOLLAR_ENDINGS})`,
  `(?!${DOLLAR_BEFORE_CARD})dollar(?:s|${UZBEK_LATIN_DOLLAR_ENDINGS})`,
  `baks${UZBEK_LATIN_DOLLAR_ENDINGS}`,
];
const DOLLAR_ADJECTIVE = `долл[ао]р${RUSSIAN_DOLLAR_ADJECTIVE_ENDINGS}`;
// A dollar card or account: the adjective, «долларовый», and the bare word before a card, «dollar kartadan»
const DOLLAR_ATTRIBUTE = `(?:${DOLLAR_ADJECTIVE}|${DOLLAR_BEFORE_CARD})`;
// A dollar named anywhere in the phrase (FT-103): the currency word, and the attribute — «долларовой картой», «dollar
// kartadan» — which is no unit of an amount: «60 долларовый» is no 60 dollars (#514)
export const DOLLAR_WORDS = [...DOLLAR_UNIT_WORDS, DOLLAR_ATTRIBUTE];
/**
 * The dollar words that say what the money was in (#546): the units, and the adjective unless a card or an account
 * follows it — «долларовой картой», «с долларового счёта» name where the money was paid from, not the currency of
 * the amount: «такси 30к долларовой картой» is 30 000 сум. «долларовыми купюрами» still names dollars.
 */
export const DOLLAR_CURRENCY_WORDS = [
  ...DOLLAR_UNIT_WORDS,
  `${DOLLAR_ADJECTIVE}(?![\\p{L}\\p{N}_])(?!\\s+${ACCOUNT_NOUN}(?![\\p{L}\\p{N}_]))`,
];

const DOLLAR_ATTRIBUTE_PATTERN = new RegExp(`(?<![\\p{L}\\p{N}_])${DOLLAR_ATTRIBUTE}(?![\\p{L}\\p{N}_])`, 'iu');
const DOLLAR_UNIT_ANYWHERE_PATTERN = new RegExp(
  `\\$|(?<![\\p{L}\\p{N}_])(?:${DOLLAR_UNIT_WORDS.join('|')})(?![\\p{L}\\p{N}_])`,
  'iu'
);

/**
 * «долларовый», «долларовой картой», «dollar kartadan»: the adjective, or the bare word before a card, which names
 * dollars but is no unit of an amount (#514, #541, #546).
 */
export function namesDollarAdjective(text: string): boolean {
  return DOLLAR_ATTRIBUTE_PATTERN.test(text);
}

/**
 * The phrase names dollars by the adjective alone — «такси 30к долларовой картой», «50 долларовыми купюрами», «taksi
 * 30000 dollar kartadan» — with no «$», «долларов», «usd»: a record it makes dollars is to check, never written
 * unflagged (#546).
 */
export function namesDollarsByAdjectiveOnly(text: string): boolean {
  return namesDollarAdjective(text) && !DOLLAR_UNIT_ANYWHERE_PATTERN.test(text);
}

// «сума», «суму», «сумы»: never a unit in a phrase (#523), but a unit in an answer to «Сколько?» — «2 сума» (#525)
export const MISSPELT_SUM_WORDS = ['сум[ауы]'];

const CURRENCY_WORD_PATTERN = new RegExp(`^(?:${[...SUM_WORDS, ...MISSPELT_SUM_WORDS, ...DOLLAR_WORDS].join('|')})$`, 'iu');

/**
 * One word that is a form of сум or of dollars, «сума» too: it says what the money was in, not what it went on, so
 * a category correction never teaches it (#530).
 */
export function isCurrencyWord(word: string): boolean {
  return CURRENCY_WORD_PATTERN.test(word);
}

const WORD_END = '(?![\\p{L}\\p{N}_])';
/** A unit of сум as a regex source, for a pattern of a whole amount: «25000 сумов». */
export const SUM_UNIT = `(?:${SUM_WORDS.join('|')})`;
/** A unit of dollars as a regex source, «$» included: «60$», «10 баксов». */
export const DOLLAR_UNIT = `(?:\\$|${DOLLAR_UNIT_WORDS.join('|')})`;

const SUM_AFTER_AMOUNT_PATTERN = new RegExp(`^\\s?${SUM_UNIT}${WORD_END}`, 'iu');
const DOLLAR_AFTER_AMOUNT_PATTERN = new RegExp(`^\\s?${DOLLAR_UNIT}${WORD_END}`, 'iu');
// «$60», «USD 60», «usd60»
const DOLLAR_BEFORE_AMOUNT_PATTERN = /(?:\$|(?<![\p{L}\p{N}_])usd)\s?$/iu;
// Anywhere in the phrase, glued to the number or not — «60000сум» — but not «сумка» (#514)
const SUM_WORD_PATTERN = new RegExp(`(?<!\\p{L})${SUM_UNIT}${WORD_END}`, 'iu');

/** The phrase names сум: «кофе 60000 сум», «60000сўм», «60 тысяч сумов», «60 000 UZS» (#514, #520). */
export function namesSum(text: string): boolean {
  return SUM_WORD_PATTERN.test(text);
}

/** A unit of сум or of dollars right after an amount: «45 сумов», «10 баксов», «9.99$» (#520). */
export function currencyUnitFollows(textAfterAmount: string): boolean {
  return SUM_AFTER_AMOUNT_PATTERN.test(textAfterAmount) || DOLLAR_AFTER_AMOUNT_PATTERN.test(textAfterAmount);
}

/** A dollar right before an amount: «$60», «USD 60» (#520). */
export function dollarPrecedes(textBeforeAmount: string): boolean {
  return DOLLAR_BEFORE_AMOUNT_PATTERN.test(textBeforeAmount);
}

// Magnitude words directly after an amount: "12 млн", "25 тыс", "15к". A bare "к"/"k" only counts
// when glued to the digits, so the preposition ("500000 к маме") and units ("4кг") stay untouched.
const MAGNITUDE_SUFFIX_SOURCE =
  "(?:\\s?(?:млрд|миллиард\\p{L}*|mlrd|млн|миллион\\p{L}*|mln|тысяч\\p{L}*|тыщ\\p{L}*|тыс|ming)|[кk])(?![\\p{L}\\p{N}_])";
const MAGNITUDE_SUFFIX_PATTERN = new RegExp(`^${MAGNITUDE_SUFFIX_SOURCE}`, 'iu');
// A decimal point inside a magnitude amount ("3.5 млн") is not sentence punctuation.
export const MAGNITUDE_DECIMAL_POINT_PATTERN = new RegExp(`(\\d)\\.(\\d+${MAGNITUDE_SUFFIX_SOURCE})`, 'giu');
// Nor is a point that groups thousands ("25.000", "1.234.567", FT-206).
export const THOUSANDS_POINT_PATTERN = /(?<=\d)\.(?=\d{3}(?!\d))/g;

const MAGNITUDE_FACTORS: Array<[RegExp, number]> = [
  [/^(?:млрд|миллиард|mlrd)/iu, 1_000_000_000],
  [/^(?:млн|миллион|mln)/iu, 1_000_000],
  [/^(?:тыс|тыщ|ming|к|k)/iu, 1_000],
];

/** What a magnitude word multiplies by: 1 000 for «к» and «тыс», a million for «млн»; 1 for none. */
export function magnitudeFactor(suffix: string): number {
  const word = suffix.trim().toLowerCase();
  if (!word) {
    return 1;
  }

  const factor = MAGNITUDE_FACTORS.find(([pattern]) => pattern.test(word));
  return factor ? factor[1] : 1;
}

export interface ParsedAmount {
  amount: number;
  textBefore: string;
  textAfter: string;
}

/**
 * Reads the single amount of a phrase together with its magnitude word, and reports the text
 * left on either side of it so callers never keep "млн" in a description or merchant.
 * Returns null when the phrase does not hold exactly one usable amount.
 */
export function parseSingleAmount(normalizedText: string): ParsedAmount | null {
  const numbers = writtenNumbersIn(normalizedText);
  if (numbers.length !== 1) {
    return null;
  }

  const [{ token, index: start }] = numbers;
  const tokenEnd = start + token.length;

  const suffix = MAGNITUDE_SUFFIX_PATTERN.exec(normalizedText.slice(tokenEnd))?.[0] ?? '';
  // "1,5 млн" reads as either 1.5 or 15 million; hand such phrases to OpenAI rather than pick one.
  if (suffix && token.includes(',')) {
    return null;
  }

  const written = readWrittenNumber(token, { beforeMagnitude: Boolean(suffix) });
  if (written === null || written <= 0) {
    return null;
  }

  return {
    amount: written * magnitudeFactor(suffix),
    textBefore: normalizedText.slice(0, start),
    textAfter: normalizedText.slice(tokenEnd + suffix.length),
  };
}

export interface TextAmount {
  value: number;
  /** The number as written, before its magnitude word: 1,5 of «1,5 млн» (#506). */
  written: number;
  /** Any form of сум right after it — «сўм», «so'm», «сумов»: the phrase writes this amount in сум (#520, #523). */
  sumMarked: boolean;
  /** «$60», «60$», «USD 60», «60 долларов», «10 баксов»: the phrase writes this amount in dollars (#514, #520). */
  dollarMarked: boolean;
}

/**
 * Every number the phrase actually spells out, each tagged with whether a currency word follows it.
 * Unlike parseSingleAmount this never gives up on multi-number text — it is used to check an
 * already-parsed amount against the text, not to pick one.
 */
export function readTextAmounts(text: string): TextAmount[] {
  const normalizedText = text.trim().replace(/\s+/g, ' ');

  return writtenNumbersIn(normalizedText).flatMap(({ token, index: start }) => {
    const afterToken = normalizedText.slice(start + token.length);
    const suffix = MAGNITUDE_SUFFIX_PATTERN.exec(afterToken)?.[0] ?? '';

    const written = readWrittenNumber(token, { beforeMagnitude: Boolean(suffix) });
    if (written === null || written <= 0) {
      return [];
    }

    const afterUnits = afterToken.slice(suffix.length);
    return [{
      value: written * magnitudeFactor(suffix),
      written,
      sumMarked: SUM_AFTER_AMOUNT_PATTERN.test(afterUnits),
      dollarMarked: dollarPrecedes(normalizedText.slice(0, start)) || DOLLAR_AFTER_AMOUNT_PATTERN.test(afterUnits),
    }];
  });
}
