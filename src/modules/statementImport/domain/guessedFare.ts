import { APPLE_PAY_SOURCE } from '../../transaction/domain/recordSource';

/**
 * A fare the phone chose (#734, #982): an Apple Pay payment Wallet gave neither amount nor merchant, written as
 * «Проезд» with the fare of the iOS settings. Wallet gives the same 0 and nothing to a shop purchase whose data it has
 * not yet got (15.12: 31 000 at a shop became «Проезд −2 500»), so the bank's row of that moment is the truth: a commit
 * of a statement writes it over such a record instead of a second one (`pairGuessedFares`).
 */
export const GUESSED_FARE_MERCHANT = 'Проезд';

/**
 * How far from the bank's moment the record of the tap is: Apple Pay writes it within a minute or two of the payment,
 * the phone's and the bank's clocks drift by minutes. Tight on purpose: metro rides of TBC come as rows of the night,
 * not of the ride, so a wider window would take a ride's record for a purchase an hour later. Should a purchase by
 * plastic fall this close to a ride, the ride's own night row still comes as new — the money ends right either way.
 */
export const GUESSED_FARE_WINDOW_MS = 10 * 60 * 1000;

export interface FareRecord {
  id: string;
  accountId: string;
  createdAt: Date;
}

export interface FareRow {
  /** Index in the commit's records. */
  index: number;
  accountId: string;
  /** The bank's moment. */
  occurredAt: string;
}

export const isGuessedFare = (record: { source?: string | null; merchant?: string | null; type?: string }) =>
  record.source === APPLE_PAY_SOURCE && record.merchant === GUESSED_FARE_MERCHANT && (record.type ?? 'expense') === 'expense';

/**
 * Pairs expense rows of a statement with guessed fares of the same account written within `GUESSED_FARE_WINDOW_MS` of
 * the bank's moment, closest first; each row and each record is taken once. Index of the row → id of the record.
 */
export function pairGuessedFares(rows: readonly FareRow[], records: readonly FareRecord[]): Map<number, string> {
  const edges: Array<{ index: number; id: string; gap: number }> = [];
  for (const row of rows) {
    const moment = Date.parse(row.occurredAt);
    if (Number.isNaN(moment)) continue;
    for (const record of records) {
      const gap = Math.abs(record.createdAt.getTime() - moment);
      if (record.accountId === row.accountId && gap <= GUESSED_FARE_WINDOW_MS) edges.push({ index: row.index, id: record.id, gap });
    }
  }
  edges.sort((a, b) => a.gap - b.gap || a.index - b.index || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const paired = new Map<number, string>();
  const taken = new Set<string>();
  for (const edge of edges) {
    if (paired.has(edge.index) || taken.has(edge.id)) continue;
    paired.set(edge.index, edge.id);
    taken.add(edge.id);
  }
  return paired;
}
