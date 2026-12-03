import { lessonWordsOf } from '../src/modules/voiceProcessing/domain/lessonWords';
import { namingWordsOf, namesNothing } from '../src/modules/voiceProcessing/domain/categoryGuess';

/**
 * #530: a currency word names no category. A correction of «такси 2 сума» used to teach «сума», and of «145к сумов»
 * «сумов»: the generic words had only «сум» and «сумма». Now every form of сум and of dollars the capture path knows
 * (`textAmounts.ts`), and «сума», «суму», «сумы» of an answer to «Сколько?», is left out of a lesson.
 */
describe('a correction never teaches a currency word (#530)', () => {
  it.each([
    ['такси 2 сума', ['такси']],
    ['145к сумов zzqx', ['zzqx']],
    ['zzqx 10 баксов', ['zzqx']],
    ['zzqx 20 долларов', ['zzqx']],
    ['zzqx 5 суму', ['zzqx']],
    ['zzqx 3 сумы', ['zzqx']],
    ['zzqx 60000 сум', ['zzqx']],
    ['zzqx 60 тысяч в сумах', ['zzqx']],
    ['zzqx 60000 сўм', ['zzqx']],
    ['zzqx 60000 uzs', ['zzqx']],
    ['zzqx 60000 sum', ['zzqx']],
    ['zzqx 60 usd', ['zzqx']],
    ['zzqx 9 долл', ['zzqx']],
    ['zzqx 9 доллара', ['zzqx']],
    ['zzqx 9 бакса', ['zzqx']],
    ['zzqx 9 dollars', ['zzqx']],
    ['zzqx в долларах', ['zzqx']],
    ['zzqx баксами', ['zzqx']],
  ])('«%s» teaches %j', (phrase, words) => {
    expect(lessonWordsOf(phrase, [])).toEqual(words);
  });

  it('an ordinary word is taught as before: «такси», «сумка», «сумма» stays generic', () => {
    expect(lessonWordsOf('такси 30000', [])).toEqual(['такси']);
    expect(lessonWordsOf('сумка 30000', [])).toEqual(['сумка']);
    expect(lessonWordsOf('сумма такси 30000', [])).toEqual(['такси']);
  });

  it.each(['сума', 'сумов', 'суму', 'сумы', 'баксов', 'долларов', 'uzs', 'usd', 'сўм'])(
    '«%s» names nothing, so a word an older correction taught is not read either',
    word => {
      expect(namesNothing(word)).toBe(true);
    }
  );

  it('a learned «сумов» does not name a category', () => {
    const named = namingWordsOf({ categories: [{ key: 'taxi', keywords: ['такси', 'сумов', 'сума'] }], merchants: [] });
    expect(named.get('taxi')).toEqual(['такси']);
  });
});
