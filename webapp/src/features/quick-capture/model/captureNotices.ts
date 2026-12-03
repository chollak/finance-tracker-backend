import { REQUEST_TIMEOUT_CODE } from '@/shared/api';
import { AMOUNT_TOO_LARGE, NBSP } from '@/shared/lib/money';
import { insideTelegram } from '@/shared/lib/telegram';
import type { CapturedNotWritten } from './types';

/**
 * The short notices of the composer and the review (FT-114), shown as an info toast (Toast.md: a title and
 * a second line of up to two, then an ellipsis — #567): what went wrong and what to do. Nothing here claims a record was saved.
 */
export interface CaptureNotice {
  title: string;
  detail: string;
}

export const NOT_UNDERSTOOD: CaptureNotice = { title: 'Не понял, что записать', detail: 'Напишите, что и сколько: «такси 18к»' };

/** Until FT-135 brings receipts: there is no receipt capture anywhere yet. */
export const RECEIPT_NOT_YET: CaptureNotice = { title: 'Фото чека — скоро', detail: 'Пока напишите текстом: «кофе 25к»' };

export const CHANGE_FAILED: CaptureNotice = { title: 'Не получилось изменить', detail: 'Проверьте связь и попробуйте ещё раз' };

export const CANCEL_FAILED: CaptureNotice = { title: 'Не получилось отменить', detail: 'Проверьте связь и нажмите ещё раз' };

export const WRITE_FAILED: CaptureNotice = { title: 'Не получилось записать', detail: 'Проверьте связь и нажмите ещё раз' };

/** Without a connection a phrase is read on the device, but only a simple one (FT-129, board «Главная без связи»). */
export const OFFLINE_NOT_UNDERSTOOD: CaptureNotice = {
  title: 'Без связи понимаю только «что и сколько»',
  detail: 'Например: «такси 18к» или «обед 45 000, кофе 25к»',
};

/** «55$» without a dollar account: the server would refuse it, so the device does not write it (FT-129). */
export const NO_DOLLAR_ACCOUNT: CaptureNotice = {
  title: 'Нет долларового счёта',
  detail: 'Запишите в сумах или добавьте счёт «Доллары»',
};

/**
 * The phrase got no answer in QUICK_CAPTURE_TIMEOUT_MS (FT-146). Not «Нет связи»: the connection may be fine and the
 * reading slow. The same client id goes with the next send, so pressing again does not write twice.
 */
export const CAPTURE_TIMED_OUT: CaptureNotice = { title: 'Не дождался ответа', detail: 'Текст остался в поле — отправьте ещё раз' };

function named(names: readonly string[]): string | null {
  const shown = names.map((name) => name.trim()).filter(Boolean);
  return shown.length > 0 ? shown.join(', ') : null;
}

/**
 * How many characters a toast's title holds in its two lines (Toast.md, #571): about 35 a line at 14px/800 in the
 * 390px column, less what a word that does not fit the end of a line leaves empty.
 */
export const TOAST_TITLE_BUDGET = 50;

/**
 * «Не записал: машина, наушники и ещё 3» — the names that fit the title's two lines, then how many more, so none is
 * lost to the ellipsis without a word. One name at least, however long: the toast cuts that one (#571).
 */
function namesTitle(prefix: string, names: readonly string[]): string {
  const all = `${prefix}${names.join(', ')}`;
  if (all.length <= TOAST_TITLE_BUDGET) return all;
  const more = (count: number) => ` и${NBSP}ещё${NBSP}${count}`;
  let shown = 1;
  while (shown < names.length - 1 && `${prefix}${names.slice(0, shown + 1).join(', ')}${more(names.length - shown - 1)}`.length <= TOAST_TITLE_BUDGET) {
    shown += 1;
  }
  return `${prefix}${names.slice(0, shown).join(', ')}${more(names.length - shown)}`;
}

function capitalized(text: string): string {
  return text.charAt(0).toLocaleUpperCase('ru-RU') + text.slice(1);
}

/** «с суммой» on one line: the preposition never hangs at the end of one (#558). */
const WITH_AMOUNT = `с${NBSP}суммой`;

/**
 * What the phrase named without an amount and so did not write (#304, FT-123): «Без суммы, не записал: такси —
 * напишите с суммой». The iOS app's words (`ios/Kapelka/UI/LastPhrase.swift`), «напишите» for its «скажите». Null
 * when nothing has a name.
 */
export function withoutAmountLine(names: readonly string[]): string | null {
  const list = named(names);
  return list ? `Без суммы, не записал: ${list} — напишите ${WITH_AMOUNT}` : null;
}

/** The same as a toast, for a phrase that named nothing else: the text stays in the field to add the amount. */
export function withoutAmountNotice(names: readonly string[]): CaptureNotice | null {
  const shown = names.map((name) => name.trim()).filter(Boolean);
  return shown.length > 0 ? { title: namesTitle('Без суммы, не записал: ', shown), detail: `Напишите ${WITH_AMOUNT}` } : null;
}

/**
 * Why the server did not write a record (#299), in the words of its ack (`buildCaptureAck.ts`). `not_saved` alone is
 * worth writing again — only it when the rest of the phrase is written (`partOfPhrase`), else the whole of it would be
 * written twice; when nothing was written, the whole phrase stays in the field and goes again as it is.
 */
function notWrittenReason(item: CapturedNotWritten, partOfPhrase = true): string {
  switch (item.reason) {
    case 'amount_too_large':
      return AMOUNT_TOO_LARGE;
    case 'amount_invalid':
      return 'сумма должна быть числом больше нуля';
    case 'no_account':
      return item.currency === 'USD' ? `нет счёта в${NBSP}долларах` : `нет счёта в${NBSP}сумах`;
    case 'not_saved':
      return partOfPhrase ? 'не получилось, напишите только это ещё раз' : 'не получилось, напишите ещё раз';
    default:
      return 'запись не прошла проверку';
  }
}

function withName(items: readonly CapturedNotWritten[]): CapturedNotWritten[] {
  return items.map((item) => ({ ...item, description: item.description.trim() })).filter((item) => item.description);
}

/** What the server did not write (#558): «Не записал: машина — сумма больше 1 000 000 000», a line per record. */
export function notWrittenLines(items: readonly CapturedNotWritten[]): string[] {
  return withName(items).map((item) => `Не записал: ${item.description} — ${notWrittenReason(item)}`);
}

/**
 * The toast for a phrase the server wrote nothing of, some of it refused (#558): the names, and the reason — one for
 * all when they share it. When they differ, the reason of the first only and how many more: the second line of a toast
 * holds two lines at most (Toast.md, #567), and a reason per name would lose the later ones to the ellipsis. The
 * title holds two lines too: the names that fit, then «и ещё N» (#571).
 * The refused come first, as on the review screen and in the iOS app. Null when nothing was refused.
 */
export function notWrittenNotice(items: readonly CapturedNotWritten[], withoutAmount: readonly string[]): CaptureNotice | null {
  const refused = withName(items);
  if (refused.length === 0) return null;
  const entries = [
    ...refused.map((item) => ({ name: item.description, reason: notWrittenReason(item, false) })),
    ...withoutAmount.map((name) => name.trim()).filter(Boolean).map((name) => ({ name, reason: 'без суммы' })),
  ];
  const [first, ...rest] = entries;
  const shared = rest.every((entry) => entry.reason === first.reason);
  const detail = shared ? capitalized(first.reason) : `${capitalized(first.name)} — ${first.reason}; ещё${NBSP}${rest.length}`;
  return { title: namesTitle('Не записал: ', entries.map((entry) => entry.name)), detail };
}

/**
 * A phrase read on the device with an amount over the server's limit (#422): not written, the text stays in the field.
 * All of it over — the words of the server's refusal (`notWrittenNotice`); a part over — «Не записал фразу» and the
 * part, so no one thinks the rest went.
 */
export function tooLargeOnDeviceNotice(names: readonly string[], wholePhrase: boolean): CaptureNotice | null {
  const items = names.map((description) => ({ description, reason: 'amount_too_large' as const }));
  if (wholePhrase) return notWrittenNotice(items, []);
  const shown = withName(items);
  if (shown.length === 0) return null;
  return { title: 'Не записал фразу', detail: `${capitalized(shown.map((item) => item.description).join(', '))} — ${AMOUNT_TOO_LARGE}` };
}

/**
 * A press again after «Не дождался ответа» (#558): the repeat brings the records from the database, without what was
 * named without an amount or refused — the server does not store them. The iOS app's card says the same.
 */
export const LOST_DETAILS_FOOTNOTE = 'Первый ответ потерялся — не знаю, всё ли из фразы записано';

function field(error: unknown, key: 'name' | 'message' | 'statusCode' | 'code'): unknown {
  return typeof error === 'object' && error !== null ? (error as Record<string, unknown>)[key] : undefined;
}

/**
 * A send that failed. `apiClient` rejects with plain `{ message, statusCode }` objects, not `Error`s, so
 * nothing here assumes `instanceof Error`. The text stays in the field in every case.
 */
export function sendFailedNotice(error: unknown): CaptureNotice {
  if (field(error, 'name') === 'CaptureTextError') {
    const message = field(error, 'message');
    return { title: typeof message === 'string' ? message : 'Не удалось разобрать текст', detail: 'Исправьте текст и отправьте снова' };
  }
  if (field(error, 'code') === REQUEST_TIMEOUT_CODE) return CAPTURE_TIMED_OUT;
  switch (field(error, 'statusCode')) {
    case 0:
      return { title: 'Нет связи с сервером', detail: 'Текст остался в поле — отправьте, когда связь вернётся' };
    case 401:
      // Inside Telegram the Mini App's initData is refused and the reopen screen shows (#316); in a browser the session
      // is over: the login screen opens (FT-128)
      return insideTelegram()
        ? { title: 'Откройте Kapelka заново', detail: 'Закройте её и откройте снова из чата с ботом' }
        : { title: 'Нужно войти снова', detail: 'Вход — через Telegram, текст останется в поле' };
    case 429:
      // The AI limit is per-IP: everyone on this address shares it (docs/QUICK_CAPTURE_API.md)
      return { title: 'Слишком много запросов', detail: 'Попробуйте через несколько минут' };
    default:
      return { title: 'Не удалось записать', detail: 'Текст остался в поле — попробуйте ещё раз' };
  }
}
