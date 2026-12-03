import { conservativeKeywordPattern } from '../../../shared/domain/semantics/semanticKeywords';
import { DOLLAR_WORDS, SUM_UNIT } from './textAmounts';

/**
 * Money changed from one currency into another (FT-104), as a phrase says it: a dollar record beside an amount in сум
 * that says this is to check, because an exchange written as one record is not an expense the parser can tell (#519).
 * Only words that leave little room for a second reading: «курсы английского 100$», «купил наушники за 100$» and
 * «конверт» (an envelope) say no exchange.
 */

const MAGNITUDE = '(?:тыс\\.?|тысяч\\p{L}*|к|k|млн|миллион\\p{L}*)';
const NOT_AFTER_WORD = '(?<![\\p{L}\\p{N}_])';
// The capture path's dollar words (#534: «купила Долли» bought no dollars), and «валюту»
const DOLLARS = `(?:\\$|(?:${[...DOLLAR_WORDS, 'валют\\p{L}*'].join('|')})(?![\\p{L}\\p{N}_]))`;

// «обмен», «поменял», «по курсу», «курсом», «разменял», «конвертировал», «конвертация» (#525)
const EXCHANGE_WORDS_PATTERN = conservativeKeywordPattern([
  'обмен\\p{L}*', 'поменя\\p{L}*', 'по курсу', 'курсом', 'размен\\p{L}*', 'конверт(?:ир|ац)\\p{L}*',
]);

// «100$ курс 12500 сум», «курс: 12 500 сум» — a rate is said in сум: «курс» right before a number in сум, not «курсы»,
// «курс английского» nor «оплатил курс 3 месяца 100$» (#525). «по курсу», «курсом» are in the words above
const RATE_IN_SUM_PATTERN = new RegExp(
  `${NOT_AFTER_WORD}курс\\s*[:=]?\\s*\\d[\\d\\s.,]*?\\s*${MAGNITUDE}?\\s*${SUM_UNIT}(?![\\p{L}\\p{N}_])`,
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
  return [EXCHANGE_WORDS_PATTERN, RATE_IN_SUM_PATTERN, DOLLARS_BOUGHT_PATTERN, ARROW_PATTERN]
    .some(pattern => pattern.test(text));
}
