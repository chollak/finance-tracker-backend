import { currencyUnitFollows, readTextAmounts } from '../src/modules/voiceProcessing/domain/textAmounts';
import { aiAnswerMoney } from '../src/modules/voiceProcessing/domain/aiAnswer';
import { expandShortenedThousands } from '../src/modules/voiceProcessing/application/captureMoney';
import { parseAmountReply } from '../src/delivery/messaging/telegram/utils/amountReply';

/**
 * #539: the dollar right after an amount is read from the same forms as the dollar anywhere in the phrase (#534) —
 * «5 dollarga», «5 долларга», «20 бакслар» are amounts in dollars. A name like «Долли» is not, nor is «долларовый» (#514).
 */
describe('a dollar after an amount takes every form of the currency word (#539)', () => {
  const IN_DOLLARS: Array<[string, number]> = [
    ['кофе 5 dollarga', 5],
    ['кофе 5 долларга', 5],
    ['обед 20 бакслар', 20],
    ['такси 3 dollarlardan', 3],
    ['кофе 5 baks', 5],
    ['кофе 5 доллоров', 5],
    ['кофе 5 долларах', 5],
    ['кофе 5 долларов', 5],
    ['такси 10 долл.', 10],
    ['netflix 9.99 dollars', 9.99],
    ['кофе 5$', 5],
  ];

  it.each(IN_DOLLARS)('«%s» writes %s in dollars', (phrase, value) => {
    expect(readTextAmounts(phrase)).toEqual([expect.objectContaining({ value, dollarMarked: true })]);
  });

  it.each(['кафе 5 Долли', 'игрушка 5 доллс', 'магазин 5 dollarama', 'кофе 60 долларовый', 'кофе 5 баксик'])(
    '«%s» writes no amount in dollars',
    phrase => {
      expect(readTextAmounts(phrase)).toEqual([expect.objectContaining({ dollarMarked: false })]);
    }
  );

  it.each([' dollarga', ' долларга', ' бакслар', ' baks'])('«%s» after a number is its unit', after => {
    expect(currencyUnitFollows(after)).toBe(true);
  });

  it.each([' Долли', ' dollarama', ' долларовый'])('«%s» after a number is no unit', after => {
    expect(currencyUnitFollows(after)).toBe(false);
  });

  it('«кофе 5 dollarga» answered as 5 is not 5 000 сум', () => {
    expect(expandShortenedThousands(5, 'кофе 5 dollarga', 'UZS')).toBe(5);
  });

  it('«кафе 5 Долли» answered as 5 сум is 5 000 сум', () => {
    expect(expandShortenedThousands(5, 'кафе 5 Долли', 'UZS')).toBe(5_000);
  });

  it.each([
    ['5 dollarga', 5],
    ['5 долларга', 5],
    ['20 бакслар', 20],
    ['20 baks', 20],
  ])('the AI\'s amount «%s» is %s dollars', (raw, amount) => {
    expect(aiAnswerMoney(raw, 'USD')).toEqual({ amount, currency: 'USD', doubtful: false });
  });

  it('the AI\'s amount «5 Долли» is no amount in dollars', () => {
    expect(aiAnswerMoney('5 Долли', 'UZS')).toEqual({ amount: 5, currency: 'UZS', doubtful: true });
  });

  it.each([
    ['5 dollarga', 500],
    ['5 долларга', 500],
    ['20 бакслар', 2_000],
  ])('the answer «%s» to «Сколько?» is dollars', (text, amountMinor) => {
    expect(parseAmountReply(text, { currency: 'UZS' })).toEqual({ kind: 'amount', amountMinor, currency: 'USD' });
  });

  it('the answer «5 Долли» to «Сколько?» is no amount', () => {
    expect(parseAmountReply('5 Долли', { currency: 'UZS' })).toBeNull();
  });
});
