import { CategoryOfRecord, categoryNamedIn, wordsOf } from './categoryGuess';

/**
 * Words of a phrase that name neither a shop nor a category: the amount's own words, the day, how it was paid. «Korzinka
 * 40к картой» names only Korzinka.
 */
const SERVICE_WORDS = new Set([
  'к', 'k', 'т', 'тыс', 'тысяч', 'тысяча', 'тысячи', 'тысячу', 'млн', 'миллион', 'миллиона', 'миллионов', 'сум', 'сума',
  'сумов', 'сумм', 'доллар', 'доллара', 'долларов', 'usd', 'нал', 'налом', 'наличные', 'наличными', 'наличкой', 'карта',
  'картой', 'карты', 'вчера', 'позавчера', 'сегодня', 'за', 'на', 'в', 'с', 'и', 'пол', 'полтора', 'полторы',
  // Amounts said aloud: «кофе тридцать тысяч»
  'один', 'одна', 'два', 'две', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять', 'десять', 'одиннадцать',
  'двенадцать', 'тринадцать', 'четырнадцать', 'пятнадцать', 'шестнадцать', 'семнадцать', 'восемнадцать',
  'девятнадцать', 'двадцать', 'тридцать', 'сорок', 'пятьдесят', 'шестьдесят', 'семьдесят', 'восемьдесят', 'девяносто',
  'сто', 'двести', 'триста', 'четыреста', 'пятьсот', 'шестьсот', 'семьсот', 'восемьсот', 'девятьсот',
]);

/**
 * The shop of a simple «<label> <amount>» (#926): the label without the words that named its category. «Korzinka
 * продукты» is Korzinka — a rule «магазин → категория» made from it finds the next «Korzinka 40000». A label that is
 * only the category's word («кофе», «такси») stays itself.
 */
export function shopOfLabel(label: string, category: CategoryOfRecord, learnedWords: readonly string[] = []): string {
  const tokens = label.trim().split(/\s+/).filter(Boolean);
  const shop = tokens.filter(token => wordsOf(token).length === 0 || !categoryNamedIn(token, category, learnedWords));
  return shop.length === 0 || shop.length === tokens.length || shop.every(token => wordsOf(token).length === 0)
    ? label.trim()
    : shop.join(' ');
}

/**
 * Whether the record's words name nothing but its merchant (#926): «кофе 30000», «Korzinka 40к картой». Then the
 * category the user last left at that merchant decides, as for a card payment (#920); a word beside it — «Korzinka
 * продукты» — is the person's own choice and stays.
 */
export function namesOnlyMerchant(recordWords: string, merchant: string): boolean {
  const own = wordsOf(merchant);
  if (own.length === 0) return false;
  return wordsOf(recordWords).every(word => /\p{N}/u.test(word) || SERVICE_WORDS.has(word) || own.includes(word));
}
