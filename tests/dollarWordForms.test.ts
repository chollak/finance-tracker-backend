import { isCurrencyWord } from '../src/modules/voiceProcessing/domain/textAmounts';
import { detectPaymentHints, stripPaymentWords } from '../src/modules/voiceProcessing/domain/paymentHints';
import { lessonWordsOf } from '../src/modules/voiceProcessing/domain/lessonWords';
import { namesExchange } from '../src/modules/voiceProcessing/domain/exchangeWords';

/**
 * #534: a dollar is named by the forms of the currency word, not by every word that starts like one. «Долли», «доллс»
 * and «dollarama» are names: a correction teaches them and the phrase is not in dollars.
 */
describe('a dollar is the forms of the currency word (#534)', () => {
  const CURRENCY_FORMS = [
    'доллар', 'доллара', 'доллару', 'долларом', 'долларе', 'доллары', 'долларов', 'долларам', 'долларами', 'долларах',
    'долларовый', 'долларовая', 'долларовой', 'долларовую', 'долл',
    'бакс', 'бакса', 'баксу', 'баксом', 'баксы', 'баксов', 'баксам', 'баксами', 'баксах',
    'dollar', 'dollars', 'Dollars', 'usd', 'USD', 'Доллары',
  ];
  const NAMES = ['Долли', 'доллс', 'dollarama', 'Долларама', 'баксик', 'dollarish', 'бакстер'];

  it.each(CURRENCY_FORMS)('«%s» is a currency word', word => {
    expect(isCurrencyWord(word)).toBe(true);
  });

  it.each(NAMES)('«%s» is no currency word', word => {
    expect(isCurrencyWord(word)).toBe(false);
  });

  it.each(['кофе 10 долларов', 'такси 10 долл.', 'обед 5 баксов', 'netflix 9.99 dollars', 'оплатил долларовой картой'])(
    '«%s» is in dollars',
    text => {
      expect(detectPaymentHints(text).currency).toBe('USD');
    }
  );

  it.each(['кафе Долли 50000 сум', 'игрушка доллс 30000', 'dollarama 40000', 'кафе Долли 50000'])(
    '«%s» is not in dollars',
    text => {
      expect(detectPaymentHints(text).currency).toBeUndefined();
    }
  );

  it('a name stays in the text when payment words are taken out', () => {
    expect(stripPaymentWords('кафе Долли 50000 в долларах')).toBe('кафе Долли 50000');
  });

  it.each([
    ['купил доллары 1 250 000 сум', true],
    ['купила 100 долларов за 1 250 000 сум', true],
    ['купила валюту 1 250 000 сум', true],
    ['купила Долли 200000 сум', false],
    ['купил dollarama 50000 сум', false],
  ])('«%s» names an exchange: %s', (text, exchange) => {
    expect(namesExchange(text)).toBe(exchange);
  });

  it.each([
    ['кафе Долли 50000 сум', ['кафе', 'долли']],
    ['dollarama 40000', ['dollarama']],
    ['zzqx 9 долларов', ['zzqx']],
  ])('«%s» teaches %j', (phrase, words) => {
    expect(lessonWordsOf(phrase, [])).toEqual(words);
  });
});
