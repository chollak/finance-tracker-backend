import type { Transaction } from '@/shared/types';
import { AMOUNT_TOO_LARGE, formatMinor, NBSP, overRecordLimit } from '@/shared/lib/money';
import { pluralRu } from '@/shared/lib/plural';
import type { QueuedRecord, QueuedRecordInput } from '../model/outbox';

/** A record of a list; one written without a connection carries `pending` until it is sent (FT-129). */
export type ListedRecord = Transaction & {
  pending?: {
    /** The device read «45» as 45 000: the row asks to check the amount. */
    checkAmount: boolean;
    /** When its phrase, chip or entry was, ms: the same for every record of one phrase. */
    writtenAt: number;
  };
};

/** A waiting record as the lists show it: its client id is its id until the server gives it one. */
export function pendingRecord(queued: QueuedRecord): ListedRecord {
  return {
    id: queued.clientId,
    date: queued.date,
    category: queued.categoryName,
    categoryId: queued.categoryId,
    description: queued.note,
    amount: queued.amountMinor / 100,
    amountMinor: queued.amountMinor,
    currency: queued.currency,
    accountId: queued.accountId,
    type: queued.type,
    userId: queued.userId,
    createdAt: new Date(queued.createdAt).toISOString(),
    pending: { checkAmount: queued.checkAmount === true, writtenAt: queued.writtenAt },
  };
}

const day = (record: Transaction) => record.date.slice(0, 10);

const writtenAt = (record: ListedRecord) => record.pending?.writtenAt ?? 0;

/**
 * The recent records with the ones waiting for the connection (board «Главная без связи»): by day, newest first, a
 * waiting record first on its day — it was written after everything the server has. The newest phrase first, and the
 * records of one phrase in the order it named them («такси 18к, кофе 25к» — Такси, then Кофе), as the board puts them.
 * Undefined while nothing is read and nothing waits.
 */
export function withPendingRecords(
  records: readonly Transaction[] | undefined,
  pending: readonly ListedRecord[],
  limit: number
): ListedRecord[] | undefined {
  if (!records && pending.length === 0) return undefined;
  const waiting = [...pending].sort(
    (a, b) => writtenAt(b) - writtenAt(a) || (a.createdAt ?? '').localeCompare(b.createdAt ?? '')
  );
  const merged: ListedRecord[] = [...waiting, ...(records ?? [])];
  // Stable: within a day the waiting ones stay first and the server's keep their order
  merged.sort((a, b) => day(b).localeCompare(day(a)));
  return merged.slice(0, limit);
}

/** «Записано на этом устройстве» (OfflineBar.md). */
export const QUEUED_TITLE = 'Записано на этом устройстве';

function recordName(record: QueuedRecordInput): string {
  const name = record.note || record.categoryName;
  return record.checkAmount ? `${name} · проверьте сумму` : name;
}

function signedAmount(record: QueuedRecordInput): string {
  const signed = record.type === 'expense' ? -record.amountMinor : record.amountMinor;
  return formatMinor(signed, record.currency, { sign: 'always' });
}

/**
 * The second line of the toast (board «Главная без связи»): «Такси · −18 000 сум · отправится со связью»; several —
 * «2 записи · отправятся со связью».
 */
export function queuedToastDetail(records: readonly QueuedRecordInput[]): string {
  if (records.length === 1) return `${recordName(records[0])} · ${signedAmount(records[0])} · отправится со связью`;
  return `${records.length} ${pluralRu(records.length, 'запись', 'записи', 'записей')} · отправятся со связью`;
}

const capitalized = (text: string) => text.charAt(0).toLocaleUpperCase('ru-RU') + text.slice(1);
const lowerFirst = (text: string) => text.charAt(0).toLocaleLowerCase('ru-RU') + text.slice(1);

/**
 * Why the server refused a record the outbox sent: over the limit (#422 — one kept before the device refused such
 * amounts) in the words of its refusal (#558); anything else is a check it did not pass, and writing it again may do.
 */
function refusedReason(record: QueuedRecordInput): string {
  return overRecordLimit(record.amountMinor) ? AMOUNT_TOO_LARGE : 'проверка не пройдена, запишите снова';
}

/**
 * The toast for the records the server refused in one send (#422), as the composer says a phrase it did not write
 * (#558): «Не записал: машина» and «−1 200 000 000 сум — сумма больше 1 000 000 000»; several — the names, and the
 * reason shared by all or the first one's with how many more, so the second line keeps to two lines (#567).
 */
export function refusedNotice(records: readonly QueuedRecordInput[]): { title: string; detail: string } | null {
  if (records.length === 0) return null;
  const entries = records.map((record) => ({ name: lowerFirst(record.note || record.categoryName), reason: refusedReason(record) }));
  const title = `Не записал: ${entries.map((entry) => entry.name).join(', ')}`;
  const [first, ...rest] = entries;
  if (rest.length === 0) return { title, detail: `${signedAmount(records[0])} — ${first.reason}` };
  const shared = rest.every((entry) => entry.reason === first.reason);
  return { title, detail: shared ? capitalized(first.reason) : `${capitalized(first.name)} — ${first.reason}; ещё${NBSP}${rest.length}` };
}
