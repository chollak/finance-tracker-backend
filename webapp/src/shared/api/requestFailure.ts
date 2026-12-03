/**
 * Why a write failed (#583), one rule for the outbox of records (#422) and the record sheet (#577):
 * - `retry` — the server will take it later: no answer (`statusCode: 0`, or nothing that came from `apiClient`), the
 *   session (401), a timeout (408), too many requests (429), or the server itself is down (5xx). Said «Проверьте связь».
 * - `gone` — 404: the record is not there any more (deleted on another device or in the bot).
 * - `refused` — any other 4xx: the server answered and will never take it. Said «проверка не пройдена». So is a status
 *   below 400 that came as an error (a redirect `fetch` did not follow, #588): the server answered, and sending the same
 *   request again brings the same answer — as the outbox had it before this rule.
 */
export type RequestFailure = 'retry' | 'gone' | 'refused';

const RETRY_STATUSES: ReadonlySet<number> = new Set([401, 408, 429]);

export function requestFailure(error: unknown): RequestFailure {
  const status = (error as { statusCode?: unknown } | null | undefined)?.statusCode;
  if (typeof status !== 'number' || status === 0 || status >= 500 || RETRY_STATUSES.has(status)) return 'retry';
  return status === 404 ? 'gone' : 'refused';
}
