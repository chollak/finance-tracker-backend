import { conservativeKeywordPattern } from '../../../shared/domain/semantics/semanticKeywords';

/**
 * Money changed from one currency into another (FT-104), as a phrase says it: a dollar record beside an amount in сум
 * that says this is to check, because an exchange written as one record is not an expense the parser can tell (#519).
 * Only words that leave little room for a second reading: «курсы английского 100$», «купил наушники за 100$» and
 * «конверт» (an envelope) say no exchange.
 */

const NOT_AFTER_WORD = '(?<![\\p{L}\\p{N}_])';
const DOLLARS = '(?:\\$|usd|долл\\p{L}*|бакс\\p{L}*|валют\\p{L}*)';

// «обмен», «поменял», «по курсу», «курсом», «разменял», «конвертировал», «конвертация» (#525)
const EXCHANGE_WORDS_PATTERN = conservativeKeywordPattern([
  'обмен\\p{L}*', 'поменя\\p{L}*', 'по курсу', 'курсом', 'размен\\p{L}*', 'конверт(?:ир|ац)\\p{L}*',
]);

// «100$ курс 12500 сум», «курс: 12 500» — «курс» right before a number, not «курсы» nor «курс английского» (#525)
const RATE_BEFORE_NUMBER_PATTERN = new RegExp(`${NOT_AFTER_WORD}курс\\s*[:=]?\\s*\\d`, 'iu');

// «купил 100$ за…», «продал $100…», «купила 100 долларов…»: dollars right after the verb are what was bought (#525)
const DOLLARS_BOUGHT_PATTERN = new RegExp(
  `${NOT_AFTER_WORD}(?:купил|продал)\\p{L}*\\s+(?:${DOLLARS}|\\d[\\d\\s.,]*?\\s*${DOLLARS})`,
  'iu'
);

// «100$ → 1 250 000 сум», «100$ -> …» (#525)
const ARROW_PATTERN = /→|->/u;

/** Whether the phrase says money was changed from one currency into another. */
export function namesExchange(text: string): boolean {
  return [EXCHANGE_WORDS_PATTERN, RATE_BEFORE_NUMBER_PATTERN, DOLLARS_BOUGHT_PATTERN, ARROW_PATTERN]
    .some(pattern => pattern.test(text));
}
