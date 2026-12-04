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
 */
export const MATCH_WINDOW = {
  beforeMs: 15 * 60 * 1000,
  afterMs: 3 * 60 * 60 * 1000,
  pairMs: 10 * 60 * 1000,
} as const;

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
  if (dayGap === 0) return { by: 'day', gapMs: offset === null ? Infinity : Math.abs(offset) };
  return null;
}

export interface Edge {
  /** Index of the operation in the list. */
  operation: number;
  /** Key of the candidate: one candidate closes one operation. */
  candidate: string;
  closeness: Closeness;
}

/**
 * Pairs operations and candidates, closest first: a match by time before any by day, a smaller gap before a larger.
 * Each operation and each candidate is taken once, so two equal purchases each find their own record, and two
 * purchases with one record leave the farther one unmatched. Ties go to the earlier operation, then the smaller key.
 */
export function assignClosest(edges: readonly Edge[]): Map<number, Edge> {
  const ordered = [...edges].sort((a, b) =>
    rank(a) - rank(b)
    || a.closeness.gapMs - b.closeness.gapMs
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

const rank = (edge: Edge) => (edge.closeness.by === 'time' ? 0 : 1);
