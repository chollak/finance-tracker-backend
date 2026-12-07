import { todayDateOnly } from '../../../shared/domain/dates/dateOnly';
import { CaptureAck, CaptureAckAction, CapturedNotWritten, CapturedTransaction, CapturedTransfer } from '../domain/quickCaptureTypes';

export interface BuildCaptureAckOptions {
  debtsDetected?: number;
  /** Records refused for what they say (#299): the ack names each with the reason. */
  notWritten?: CapturedNotWritten[];
  /** Transfers between own accounts the phrase made (#763): a line each. */
  transfers?: CapturedTransfer[];
  /** ISO date (YYYY-MM-DD) used to render "Сегодня"; the user's today by default. Injectable so the formatter stays pure in tests. */
  today?: string;
}

/**
 * Groups thousands with a plain space and keeps kopeck-style fractions only when they exist,
 * so "18000" reads as "18 000" and "1234.5" as "1 234,50". Dollars always show cents: "55,00".
 */
function formatAmount(amount: number, alwaysCents = false): string {
  const abs = Math.abs(amount);
  const [whole, fraction] = (Number.isInteger(abs) && !alwaysCents ? abs.toFixed(0) : abs.toFixed(2)).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

  return fraction ? `${grouped},${fraction}` : grouped;
}

/** In the record's currency (FT-103): «18 000 сум», «55,00 USD» — never dollars written as сум. */
function formatAmountWithCurrency(transaction: CapturedTransaction): string {
  const sign = transaction.type === 'income' ? '+' : '';
  const usd = transaction.currency === 'USD';
  return `${sign}${formatAmount(transaction.amount, usd)} ${usd ? 'USD' : 'сум'}`;
}

function capitalize(value: string): string {
  return value.charAt(0).toLocaleUpperCase('ru-RU') + value.slice(1);
}

function sameLabel(a: string, b: string): boolean {
  return a.trim().toLocaleLowerCase('ru-RU') === b.trim().toLocaleLowerCase('ru-RU');
}

/** A category the AI guessed (FT-138) carries «?», as on the bot board: «Покупки?». */
function shownCategory(transaction: CapturedTransaction, name: string): string {
  const guessed = transaction.assumptions?.some(assumption => assumption.kind === 'category') ?? false;
  return guessed ? `${name}?` : name;
}

/**
 * `withCategory` is dropped for multi-item acks so each line stays scannable, and it is
 * also dropped when the label we have *is* the category name (no "Транспорт · Транспорт"),
 * including when the parser echoes it in another case ("кофе" for "Кофе"). Such a label
 * stands for the category, so a guessed one keeps its «?»: "Покупки? · 180 000 сум".
 */
function summaryLine(transaction: CapturedTransaction, withCategory: boolean): string {
  // The record's category is already the name of the user's category (FT-099)
  const name = transaction.category;
  const label = transaction.description?.trim() || transaction.merchant?.trim() || '';
  const labelIsCategory = !label || sameLabel(label, name);

  const parts = [
    labelIsCategory ? shownCategory(transaction, capitalize(label || name)) : capitalize(label),
    formatAmountWithCurrency(transaction),
  ];
  if (withCategory && !labelIsCategory) {
    parts.push(shownCategory(transaction, name));
  }

  return parts.join(' · ');
}

/**
 * A written record's date is its calendar day, `YYYY-MM-DD` (`CreateTransactionUseCase`); a timestamp is still cut to
 * its day here, so the ack never shows a time. Anything else (a free-form date) is passed through untouched.
 */
function calendarDay(date: string): string {
  return /^\d{4}-\d{2}-\d{2}T/.test(date) ? date.slice(0, 10) : date;
}

function detailsFor(transaction: CapturedTransaction, today: string): string {
  const day = calendarDay(transaction.date);
  const dateLabel = day === calendarDay(today) ? 'Сегодня' : day;
  // Income is not a real expense either, but saying so would be noise; the hint is for
  // transfers/savings/withdrawals, where users expect the money to show up as spending.
  const hint = !transaction.countsAsRealExpense && transaction.type !== 'income'
    ? 'Не входит в расходы'
    : undefined;

  return [dateLabel, hint].filter(Boolean).join(' · ');
}

/** Why a record was refused, in the words of the ack (#299). */
function notWrittenReason(item: CapturedNotWritten): string {
  switch (item.reason) {
    case 'amount_too_large': return 'сумма больше 1 000 000 000';
    case 'amount_invalid': return 'сумма должна быть числом больше нуля';
    case 'no_account': return item.currency === 'USD' ? 'нет счёта в долларах' : 'нет счёта в сумах';
    case 'own_transfer': return 'это перевод между счетами — «Счета» → «Перевести»';
    default: return 'запись не прошла проверку';
  }
}

/** «Карта → Наличные · 200 000 сум» (#763). */
function transferLine(transfer: CapturedTransfer): string {
  const usd = transfer.currency === 'USD';
  return `${transfer.fromAccount} → ${transfer.toAccount} · ${formatAmount(transfer.amountMinor / 100, usd)} ${usd ? 'USD' : 'сум'}`;
}

/** «Машина — сумма больше 1 000 000 000»; after written records, «Машина — не записал: сумма больше …». */
function notWrittenLine(item: CapturedNotWritten, afterWritten: boolean): string {
  return `${capitalize(item.description)} — ${afterWritten ? 'не записал: ' : ''}${notWrittenReason(item)}`;
}

/** The written records' summary with a line for every refused one under it. */
function withNotWritten(ack: CaptureAck, notWritten: CapturedNotWritten[]): CaptureAck {
  if (notWritten.length === 0) return ack;
  return { ...ack, summary: [ack.summary, ...notWritten.map(item => notWrittenLine(item, true))].join('\n') };
}

function actionsFor(reviewCount: number): CaptureAckAction[] {
  return reviewCount > 0 ? ['edit', 'delete', 'review'] : ['edit', 'delete'];
}

/**
 * Builds the compact confirmation every client shows after a capture. Pure by design:
 * Telegram, the Mini App and a future Shortcut must agree on the same wording.
 */
export function buildCaptureAck(
  transactions: CapturedTransaction[],
  options: BuildCaptureAckOptions = {}
): CaptureAck {
  const debtsDetected = options.debtsDetected ?? 0;
  const today = options.today ?? todayDateOnly();
  const notWritten = options.notWritten ?? [];
  const transfers = options.transfers ?? [];

  // Only transfers (#763): moved between the accounts, nothing spent
  if (transactions.length === 0 && debtsDetected === 0 && transfers.length > 0) {
    return withNotWritten({
      title: transfers.length === 1 ? 'Перевёл' : `Перевёл ${transfers.length}`,
      summary: transfers.map(transferLine).join('\n'),
      details: 'Между вашими счетами — не входит в расходы',
      actions: [],
    }, notWritten);
  }

  if (transactions.length === 0) {
    // A debt was persisted even though no transaction was: do not report "nothing found".
    if (debtsDetected > 0) {
      return {
        title: 'Записал долг',
        summary: `Долгов записано: ${debtsDetected}`,
        details: 'Проверьте в разделе долгов',
        actions: ['review'],
      };
    }

    // Read, but refused for what it says (#299): not «не нашёл» — the person is told what and why
    if (notWritten.length > 0) {
      return {
        title: 'Не записал',
        summary: notWritten.map(item => notWrittenLine(item, false)).join('\n'),
        actions: [],
      };
    }

    return {
      title: 'Не нашёл операцию',
      summary: 'Не удалось распознать сумму или операцию',
      actions: [],
    };
  }

  const reviewCount = transactions.filter(transaction => transaction.needsReview).length;

  if (transactions.length === 1) {
    const [transaction] = transactions;

    return withNotWritten({
      title: reviewCount > 0 ? 'Нужно проверить' : 'Записал',
      summary: summaryLine(transaction, true),
      details: detailsFor(transaction, today),
      actions: actionsFor(reviewCount),
    }, notWritten);
  }

  return withNotWritten({
    title: reviewCount > 0
      ? `Записал ${transactions.length} · ${reviewCount} к проверке`
      : `Записал ${transactions.length}`,
    summary: transactions.map(transaction => summaryLine(transaction, false)).join('\n'),
    actions: actionsFor(reviewCount),
  }, notWritten);
}
