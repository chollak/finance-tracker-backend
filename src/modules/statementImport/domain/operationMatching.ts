import { MatchedBy } from './statementReview';

/**
 * How close a record (or a move) of Kapelka must be to an operation of the statement to be the same payment (#625,
 * statement-import.md «Сопоставление»). Both files give the bank's moment in Tashkent time; a record keeps its day
 * (`date`, the phone's day for Apple Pay) and the moment the server wrote it (`createdAt`).
 *
 * - `beforeMs` — a record written up to 15 minutes before the bank's moment: the phone's, the PC's and the bank's
 *   clocks drift apart by minutes (the capture allows 5 minutes of drift on its own), and the bank may stamp a row a
 *   little after the tap.
 * - `afterMs` — up to 3 hours after it: Apple Pay arrives within seconds, the offline queue or a phrase in the bot
 *   comes later; further on, a record of the same day is still found by its day.
 * - `pairMs` — a debit of one card and a credit of another are one transfer when 10 minutes apart at most.
 * - `postingDays` — how many days after a purchase Payme may date its posting: a Payme row is the copy of a bank row
 *   dated that many days before it at most; a Payme row without one, that close to the bank statement's days, is asked.
 * - `recordPostingDays` — how many days before a row dated by its posting the record of its purchase may be (#645):
 *   five, since a Visa purchase of Saturday is posted on Wednesday (#972, a real statement of December 2026).
 * - `replacedRowDays` — the same for a record whose own row left the statement, replaced by its posting (#990): a few
 *   days more, since the row that is gone already says the bank dated the purchase anew.
 */
export const MATCH_WINDOW = {
  beforeMs: 15 * 60 * 1000,
  afterMs: 3 * 60 * 60 * 1000,
  pairMs: 10 * 60 * 1000,
  postingDays: 3,
  recordPostingDays: 5,
  replacedRowDays: 7,
} as const;

/**
 * How far apart in тийины two rows of one money may be and still be one operation (#643): a transfer between own cards,
 * a row and the move written for it, a Payme row and its bank row. Two banks round a transfer differently — the debit
 * in Payme …,07, the credit in TBC …,06 — so an exact amount leaves the pair as two questions. One сум at most: two
 * different payments that close in amount, the same minutes and cards, are not met in practice. Of several, the
 * closest amount goes first (`Edge.amountGapMinor`), then the closest moment.
 */
export const MATCH_AMOUNT_TOLERANCE_MINOR = 100;

/** How far apart two amounts are, or null when further than `MATCH_AMOUNT_TOLERANCE_MINOR`. */
export function amountGapOf(a: number, b: number): number | null {
  const gap = Math.abs(a - b);
  return gap <= MATCH_AMOUNT_TOLERANCE_MINOR ? gap : null;
}

/** What of an operation the matching reads: its day and moment. */
export interface OperationMoment {
  /** YYYY-MM-DD in Tashkent. */
  day: string;
  ms: number;
}

/** What of a record or a move the matching reads. */
export interface CandidateMoment {
  /** YYYY-MM-DD; older records may keep a full moment, whose first ten characters are the day. */
  date: string;
  /** ISO moment it was written; null when unknown. */
  createdAt: string | null;
}

export interface Closeness {
  by: Exclude<MatchedBy, 'external_id'>;
  /** How far the moment of writing is from the bank's; Infinity when unknown. */
  gapMs: number;
  /**
   * A match by day written before the operation, further than the window allows: almost surely another payment of
   * the same amount, so it comes after every record of that day written after the operation.
   */
  writtenBefore?: boolean;
  /**
   * A record dated a day or more before the operation, past the window (#645): the bank dated the row by its posting —
   * TBC and Payme post a card purchase 1–5 days after it. Comes after every other match.
   */
  postedLater?: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS);
}

/**
 * Whether the candidate can be the operation, and how close it is. `time` — dated the operation's day or the day
 * next to it (a purchase at 23:58 written at 00:05) and written within the window; `day` — dated the operation's day,
 * written whenever. A day further is never the same payment.
 */
export function closenessOf(operation: OperationMoment, candidate: CandidateMoment): Closeness | null {
  const dayGap = Math.abs(daysBetween(candidate.date.slice(0, 10), operation.day));
  if (!(dayGap <= 1)) return null;
  const written = candidate.createdAt ? Date.parse(candidate.createdAt) : NaN;
  const offset = Number.isNaN(written) ? null : written - operation.ms;
  if (offset !== null && offset >= -MATCH_WINDOW.beforeMs && offset <= MATCH_WINDOW.afterMs) {
    return { by: 'time', gapMs: Math.abs(offset) };
  }
  if (dayGap === 0) {
    return offset === null ? { by: 'day', gapMs: Infinity } : { by: 'day', gapMs: Math.abs(offset), writtenBefore: offset < 0 };
  }
  return null;
}

/**
 * Whether the row is dated by a posting (#990): Payme moves a TBC card's purchase from its own time to the night the bank
 * posted it — 23:56–01:07 in the statements of December 2026.
 */
export function isPostedAtNight(occurredAt: string): boolean {
  const time = occurredAt.slice(11, 16);
  return time >= '23:30' || time < '02:00';
}

/**
 * A record dated before the operation by 1 to `days` (`MATCH_WINDOW.recordPostingDays`) days, whenever it was written (#645): the
 * purchase of that day the bank posted later, recorded by Apple Pay at the moment of the purchase or entered afterwards
 * for its day. Only for what `closenessOf` does not find; the closer day goes first, then the closer moment of writing.
 */
export function postedLaterOf(
  operation: OperationMoment, candidate: CandidateMoment, days: number = MATCH_WINDOW.recordPostingDays,
): Closeness | null {
  const daysBefore = daysBetween(operation.day, candidate.date.slice(0, 10));
  if (!(daysBefore >= 1 && daysBefore <= days)) return null;
  const written = candidate.createdAt ? Date.parse(candidate.createdAt) : NaN;
  const writtenGap = Number.isNaN(written) ? DAY_MS - 1 : Math.min(Math.abs(written - operation.ms), DAY_MS - 1);
  return { by: 'day', gapMs: (daysBefore - 1) * DAY_MS + writtenGap, postedLater: true };
}

export interface Edge {
  /** Index of the operation in the list. */
  operation: number;
  /** Key of the candidate: one candidate closes one operation. */
  candidate: string;
  closeness: Closeness;
  /** How far the amounts are, in тийины, where they may differ (`MATCH_AMOUNT_TOLERANCE_MINOR`); 0 when omitted. */
  amountGapMinor?: number;
}

/**
 * Pairs operations and candidates, closest first: the closer amount before any other (#643), then a match by time before any by day, by day a record written after the
 * operation before one written before it, a smaller gap before a larger. Each operation and each candidate is taken
 * once, so two equal purchases each find their own record, and two purchases with one record leave the farther one
 * unmatched. A match by posting (#645) comes after all of them. At an equal gap the operation with fewer candidates goes first — it has nowhere else to go (a purchase
 * at 23:50 and one at 00:20 both 15 minutes from the record of 00:05, only the first has another record); then the
 * earlier operation, then the smaller key.
 */
export function assignClosest(edges: readonly Edge[]): Map<number, Edge> {
  const choices = new Map<number, number>();
  // A record of an earlier day by its posting (#645) is the last resort, not another place to go
  for (const edge of edges) choices.set(edge.operation, (choices.get(edge.operation) ?? 0) + (edge.closeness.postedLater ? 0 : 1));
  const ordered = [...edges].sort((a, b) =>
    (a.amountGapMinor ?? 0) - (b.amountGapMinor ?? 0)
    || rank(a) - rank(b)
    || a.closeness.gapMs - b.closeness.gapMs
    || choices.get(a.operation)! - choices.get(b.operation)!
    || a.operation - b.operation
    || (a.candidate < b.candidate ? -1 : a.candidate > b.candidate ? 1 : 0));
  const taken = new Set<string>();
  const assigned = new Map<number, Edge>();
  for (const edge of ordered) {
    if (assigned.has(edge.operation) || taken.has(edge.candidate)) continue;
    assigned.set(edge.operation, edge);
    taken.add(edge.candidate);
  }
  return assigned;
}

const rank = (edge: Edge) =>
  edge.closeness.by === 'time' ? 0 : edge.closeness.postedLater ? 3 : edge.closeness.writtenBefore ? 2 : 1;
