import { AccountWithBalance } from '../../../modules/account/domain/account';
import { AccountsSummary } from '../../../modules/account/application/accountBook';
import { MINOR_PER_MAJOR, wholeSumMinor } from '../../../shared/domain/money/money';

/** What Alice shows on a screen (`text`) and says (`tts`): the numbers grouped for the eye, plain for the voice. */
export interface Speech {
  text: string;
  tts: string;
}

/** The Russian plural: 1 сум, 2 сума, 5 сумов; 11–14 always the third form. */
export function pluralRu(count: number, one: string, few: string, many: string): string {
  const n = Math.abs(count) % 100;
  if (n >= 11 && n <= 14) return many;
  const last = n % 10;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}

/** 1250000 → «1 250 000» with a no-break space, as the app shows sums. */
function grouped(value: number): string {
  return String(Math.abs(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** An amount said and shown: «1 250 000 сумов», «120 долларов 50 центов», «минус 5 000 сумов». */
export function speakAmount(minor: number, currency: AccountWithBalance['currency']): Speech {
  const sign = minor < 0 ? 'минус ' : '';
  if (currency === 'USD') {
    const dollars = Math.trunc(Math.abs(minor) / MINOR_PER_MAJOR);
    const cents = Math.abs(minor) % MINOR_PER_MAJOR;
    const dollarWord = pluralRu(dollars, 'доллар', 'доллара', 'долларов');
    const centPart = cents ? ` ${cents} ${pluralRu(cents, 'цент', 'цента', 'центов')}` : '';
    return {
      text: `${sign}${grouped(dollars)} ${dollarWord}${centPart}`,
      tts: `${sign}${dollars} ${dollarWord}${centPart}`,
    };
  }
  const sums = wholeSumMinor(minor) / MINOR_PER_MAJOR;
  const word = pluralRu(sums, 'сум', 'сума', 'сумов');
  return { text: `${sign}${grouped(sums)} ${word}`, tts: `${sign}${Math.abs(sums)} ${word}` };
}

/** Lower case, «ё» as «е», only letters and digits split by single spaces, padded: ` на карте uzcard `. */
function words(text: string): string {
  return ` ${text.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
}

/** Latin letters as Alice hears them in Cyrillic: «Uzcard» is heard as «узкард», «Humo» as «хумо». */
const LATIN_TO_CYRILLIC: Record<string, string> = {
  a: 'а', b: 'б', c: 'к', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'х', i: 'и', j: 'дж', k: 'к', l: 'л', m: 'м', n: 'н',
  o: 'о', p: 'п', q: 'к', r: 'р', s: 'с', t: 'т', u: 'у', v: 'в', w: 'в', x: 'кс', y: 'й', z: 'з',
};

function cyrillicOf(text: string): string {
  return text.replace(/[a-z]/g, letter => LATIN_TO_CYRILLIC[letter] ?? letter);
}

/** Whether the phrase names the account, as written or as Alice spells a Latin name. */
function names(phrase: string, account: AccountWithBalance): boolean {
  const name = words(account.name).trim();
  if (!name) return false;
  return phrase.includes(` ${name} `) || phrase.includes(` ${cyrillicOf(name)} `);
}

/**
 * The accounts the phrase asks about: the ones it names; else, with `preferred` set (ALICE_SKILL_ACCOUNT, #916), the
 * visible ones whose name holds it; else cash for «наличные», dollars for «доллары», cards for «карта» — each only when
 * there are such; else every visible one.
 */
export function accountsAsked(phrase: string, accounts: readonly AccountWithBalance[], preferred = ''): AccountWithBalance[] {
  const visible = accounts.filter(account => !account.isHidden);
  const said = words(phrase);
  const named = visible.filter(account => names(said, account));
  if (named.length > 0) return named;
  const wanted = words(preferred).trim();
  if (wanted) {
    const kept = visible.filter(account => words(account.name).includes(wanted));
    if (kept.length > 0) return kept;
  }
  const narrowed = [
    { heard: / (налич|нал )/, keep: (account: AccountWithBalance) => account.kind === 'cash' },
    { heard: / доллар/, keep: (account: AccountWithBalance) => account.currency === 'USD' },
    { heard: / карт/, keep: (account: AccountWithBalance) => account.kind === 'card' },
  ];
  for (const { heard, keep } of narrowed) {
    if (!heard.test(said)) continue;
    const kept = visible.filter(keep);
    if (kept.length > 0) return kept;
  }
  return visible;
}

/**
 * The answer to «сколько на карте»: each account asked about, and the total in сум when there are several in сум.
 * «Uzcard — 1 250 000 сумов.» The balance is the one Kapelka counts from its records, as on Home.
 */
export function balanceSpeech(phrase: string, summary: Pick<AccountsSummary, 'accounts'>, preferred = ''): Speech {
  const asked = accountsAsked(phrase, summary.accounts, preferred);
  if (asked.length === 0) {
    const none = 'В Капельке пока нет счетов. Добавьте счёт в приложении.';
    return { text: none, tts: none };
  }
  const lines = asked.map(account => {
    const amount = speakAmount(account.balanceMinor, account.currency);
    return { text: `${account.name} — ${amount.text}.`, tts: `${account.name} - ${amount.tts}.` };
  });
  if (asked.length > 1 && asked.every(account => account.currency === 'UZS')) {
    const total = speakAmount(asked.reduce((sum, account) => sum + wholeSumMinor(account.balanceMinor), 0), 'UZS');
    lines.push({ text: `Всего ${total.text}.`, tts: `Всего ${total.tts}.` });
  }
  return { text: lines.map(line => line.text).join(' '), tts: lines.map(line => line.tts).join(' ') };
}
