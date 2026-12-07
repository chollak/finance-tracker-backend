import { REQUEST_TIMEOUT_CODE } from '@/shared/api';
import { AMOUNT_TOO_LARGE, NBSP, formatMinor } from '@/shared/lib/money';
import { insideTelegram } from '@/shared/lib/telegram';
import { capitalized, namesTitle } from '@/shared/lib/text';
import type { CapturedNotWritten, CapturedTransfer } from './types';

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
 * A transfer the phrase made (#763), as the transfer form says one (`transferForm.ts`): «Перевод записан», «Карта →
 * Наличные · 200 000 сум»; a few — how many, and the first.
 */
export function transfersNotice(transfers: readonly CapturedTransfer[]): CaptureNotice | null {
  const [first] = transfers;
  if (!first) return null;
  const line = `${first.fromAccount} → ${first.toAccount} · ${formatMinor(first.amountMinor, first.currency)}`;
  return transfers.length === 1
    ? { title: 'Перевод записан', detail: line }
    : { title: `Переводов записано: ${transfers.length}`, detail: `${line}; ещё${NBSP}${transfers.length - 1}` };
}

/** Money moved between two of the user's accounts: a transfer, made on the accounts screen, not a record. */
const OWN_TRANSFER = 'это перевод между счетами — «Счета» → «Перевести»';

/**
 * Why the server did not write a record (#299), in the words of its ack (`buildCaptureAck.ts`). A reason this build
 * does not know is said as a refusal.
 */
function notWrittenReason(item: CapturedNotWritten): string {
  switch (item.reason) {
    case 'amount_too_large':
      return AMOUNT_TOO_LARGE;
    case 'amount_invalid':
      return 'сумма должна быть числом больше нуля';
    case 'no_account':
      return item.currency === 'USD' ? `нет счёта в${NBSP}долларах` : `нет счёта в${NBSP}сумах`;
    case 'own_transfer':
      return OWN_TRANSFER;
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
    ...refused.map((item) => ({ name: item.description, reason: notWrittenReason(item) })),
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
/** The phrase was not read: the AI did not answer (Mini App audit 2026-12). Manual entry works without it. */
export const CAPTURE_AI_UNAVAILABLE: CaptureNotice = {
  title: 'Не получилось разобрать текст',
  detail: 'Текст остался в поле — попробуйте ещё раз или введите вручную',
};

/** The AI readings of the day are spent (#770): `429 AI_DAILY_LIMIT`. Manual entry writes without the AI. */
export const CAPTURE_AI_DAILY_LIMIT: CaptureNotice = {
  title: 'Разборы на сегодня закончились',
  detail: 'Текст остался в поле — завтра снова, а сейчас можно ввести вручную',
};

export function sendFailedNotice(error: unknown): CaptureNotice {
  if (field(error, 'name') === 'CaptureTextError') {
    const message = field(error, 'message');
    return { title: typeof message === 'string' ? message : 'Не удалось разобрать текст', detail: 'Исправьте текст и отправьте снова' };
  }
  if (field(error, 'code') === REQUEST_TIMEOUT_CODE) return CAPTURE_TIMED_OUT;
  // The server's own answer: the AI that reads the phrase did not answer. A gateway's 502 without the server is not
  // this one — the server is down, and manual entry would not help either
  if (field(error, 'code') === 'EXTERNAL_SERVICE_ERROR') return CAPTURE_AI_UNAVAILABLE;
  // The person's AI readings for today are spent (#770): the phrase waits for tomorrow, or manual entry now
  if (field(error, 'code') === 'AI_DAILY_LIMIT') return CAPTURE_AI_DAILY_LIMIT;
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
      // The per-address limit of AI requests: everyone on this address shares it (docs/QUICK_CAPTURE_API.md)
      return { title: 'Слишком много запросов', detail: 'Попробуйте через несколько минут' };
    default:
      return { title: 'Не удалось записать', detail: 'Текст остался в поле — попробуйте ещё раз' };
  }
}
