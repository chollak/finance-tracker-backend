import { conservativeKeywordPattern } from '../../../shared/domain/semantics/semanticKeywords';
import { DOLLAR_CURRENCY_WORDS, readTextAmounts, SUM_UNIT } from './textAmounts';

/**
 * Money changed from one currency into another (FT-104), as a phrase says it: a dollar record beside an amount in сум
 * that says this is to check, because an exchange written as one record is not an expense the parser can tell (#519).
 * Only words that leave little room for a second reading: «курсы английского 100$», «купил наушники за 100$» and
 * «конверт» (an envelope) say no exchange.
 */

const MAGNITUDE = '(?:тыс\\.?|тысяч\\p{L}*|к|k|млн|миллион\\p{L}*)';
const NOT_AFTER_WORD = '(?<![\\p{L}\\p{N}_])';
// The capture path's dollar words (#534: «купила Долли» bought no dollars), and «валюту»; «долларовой картой» is a card,
// no dollars changed (#546)
const DOLLARS = `(?:\\$|(?:${[...DOLLAR_CURRENCY_WORDS, 'валют\\p{L}*'].join('|')})(?![\\p{L}\\p{N}_]))`;

// «обмен», «по курсу», «курсом», «конвертировал», «конвертация» (#525)
const EXCHANGE_WORDS_PATTERN = conservativeKeywordPattern([
  'обмен\\p{L}*', 'по курсу', 'курсом', 'конверт(?:ир|ац)\\p{L}*',
]);

const CHANGED_VERB = `${NOT_AFTER_WORD}(?:поменя|размен)\\p{L}*`;
// «поменял 100$», «разменял доллары», «поменял на сумы 100$»: changed money — not «поменял масло 20$ за 2 литра» (#546)
const CHANGED_MONEY_PATTERN = new RegExp(
  `${CHANGED_VERB}(?:\\s+(?:на|в))?\\s+(?:\\d|${DOLLARS}|(?:сум|сўм|деньг)\\p{L}*)`,
  'iu'
);
const CHANGED_VERB_PATTERN = new RegExp(CHANGED_VERB, 'iu');
const DOLLARS_NAMED_PATTERN = new RegExp(`\\$|${NOT_AFTER_WORD}${DOLLARS}`, 'iu');

/**
 * «поменял сегодня 100$ на 1 280 000 сум», «поменял у менялы доллары на … сум»: the verb, dollars and an amount in сум —
 * whatever words stand between them (#546). «поменял масло 20$ за 2 литра» writes no сум.
 */
function changedDollarsForSum(text: string): boolean {
  return CHANGED_VERB_PATTERN.test(text) && DOLLARS_NAMED_PATTERN.test(text)
    && readTextAmounts(text).some(({ sumMarked }) => sumMarked);
}

// «100$ курс 12500 сум», «курс: 12 500 сум» — a rate is said in сум: «курс» right before a number in сум, not «курсы»,
// «курс английского» nor «оплатил курс 3 месяца 100$» (#525). «по курсу», «курсом» are in the words above
const RATE_IN_SUM_PATTERN = new RegExp(
  `${NOT_AFTER_WORD}курс\\s*[:=]?\\s*\\d[\\d\\s.,]*?\\s*${MAGNITUDE}?\\s*${SUM_UNIT}(?![\\p{L}\\p{N}_])`,
  'iu'
);

// «курс 12800 за доллар», «курс 12 800 сум за 1$»: a rate said per dollar (#541)
const RATE_PER_DOLLAR_PATTERN = new RegExp(
  `${NOT_AFTER_WORD}курс\\s*[:=]?\\s*\\d[\\d\\s.,]*?\\s*${MAGNITUDE}?\\s*(?:${SUM_UNIT}\\s*)?за\\s+(?:1\\s*)?${DOLLARS}`,
  'iu'
);

// A rate in сум is thousands: «12800», «12 800», «12.800», «12.8к» — not «по 2 штуки», «по 50$»; and a price of something
// else is no rate: «по 1000 за ночь», «по 1000 штук» (#546) — only «за доллар» may follow it
const NOT_A_PRICE_OF_ELSE = `(?!\\s*(?:за\\s+(?!(?:1\\s*)?${DOLLARS})|шт(?![\\p{L}])|штук\\p{L}*))`;
const RATE_NUMBER =
  `(?:\\d{4,}|\\d{1,3}(?:[\\s.,]\\d{3})+|\\d+(?:[.,]\\d+)?\\s*${MAGNITUDE})(?![\\p{L}\\p{N}_])${NOT_A_PRICE_OF_ELSE}`;
// «100 долларов по 12800», «100$ по 12 800», «$100 по 12800»: dollars at a rate (#541)
const DOLLARS_AT_RATE_PATTERN = new RegExp(
  `(?:\\$\\s?\\d[\\d.,]*|\\d[\\d\\s.,]*?\\s*${DOLLARS})\\s+по\\s+${RATE_NUMBER}`,
  'iu'
);

// «купил 100$ за…», «продал $100…», «купила 100 долларов…»: dollars right after the verb are what was bought (#525)
const DOLLARS_BOUGHT_PATTERN = new RegExp(
  `${NOT_AFTER_WORD}(?:купил|продал)\\p{L}*\\s+(?:${DOLLARS}|\\d[\\d\\s.,]*?\\s*${DOLLARS})`,
  'iu'
);

// «100$ → 1 250 000 сум», «100$ -> …» (#525)
const ARROW_PATTERN = /→|->/u;

/** Whether the phrase says money was changed from one currency into another. */
export function namesExchange(text: string): boolean {
  return [
    EXCHANGE_WORDS_PATTERN, CHANGED_MONEY_PATTERN, RATE_IN_SUM_PATTERN, RATE_PER_DOLLAR_PATTERN, DOLLARS_AT_RATE_PATTERN, DOLLARS_BOUGHT_PATTERN,
    ARROW_PATTERN,
  ]
    .some(pattern => pattern.test(text)) || changedDollarsForSum(text);
}
