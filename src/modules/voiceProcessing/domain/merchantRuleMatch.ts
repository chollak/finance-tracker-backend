import { isBareBrand } from './categoryGuess';
import { merchantKey } from './lessonWords';

/**
 * Which of the user's rules «магазин → категория» (roadmap №4, #918) a merchant falls under. Its key first, whole
 * (`merchantKey`: «ZZQX 77» is «ZZQX 78»); else the rule whose every word the merchant has and whose first word is the
 * merchant's first — the bank and Wallet add a branch or a city: a rule of «Korzinka» finds «KORZINKA SMART CHILONZOR»,
 * not «MINI KORZINKA». The rule of more words wins. A rule of a bare brand («Yandex») is of that merchant only: «Yandex
 * Go» and «Yandex Eda» are two services.
 */
export function matchMerchantRule<T>(rules: ReadonlyMap<string, T>, merchant: string | undefined): T | undefined {
  const key = merchant ? merchantKey(merchant) : '';
  if (!key) return undefined;
  const exact = rules.get(key);
  if (exact !== undefined) return exact;
  const words = key.split(' ');
  let best: { size: number; value: T } | undefined;
  for (const [ruleKey, value] of rules) {
    const ruleWords = ruleKey.split(' ').filter(Boolean);
    if (ruleWords.length === 0 || ruleWords.length >= words.length || ruleWords[0] !== words[0]) continue;
    if (isBareBrand(ruleKey) || !ruleWords.every(word => words.includes(word))) continue;
    if (!best || ruleWords.length > best.size) best = { size: ruleWords.length, value };
  }
  return best?.value;
}
