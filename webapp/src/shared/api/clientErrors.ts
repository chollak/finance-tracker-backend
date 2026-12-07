import { env } from '../config/env';
import { getAuthHeaders } from './client';

export type ClientErrorKind = 'render' | 'error' | 'rejection';

/** At most this many reports in one session: an error in a loop is told a few times, not a thousand. */
export const MAX_REPORTS_PER_SESSION = 10;

const reported = new Set<string>();

/** Forgets what this session reported: for the tests. */
export function resetClientErrorReports(): void {
  reported.clear();
}

/**
 * Tells the server about an error the Mini App caught (#704): `POST /api/client-errors`, where it joins the server's
 * own errors — the journal, the admins' alert, the error tracker. The error's name, message and stack, the screen's
 * path without its query, nothing the user typed. The same error once a session, MAX_REPORTS_PER_SESSION in all; a
 * report that does not go is dropped — reporting never fails the screen.
 */
export function reportClientError(error: unknown, kind: ClientErrorKind): void {
  const failure = error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Non-error value thrown');
  const key = `${kind}|${failure.name}|${failure.message}`;
  if (reported.has(key) || reported.size >= MAX_REPORTS_PER_SESSION) return;
  reported.add(key);

  const body = {
    platform: 'webapp',
    kind,
    name: failure.name,
    message: failure.message,
    stack: failure.stack,
    path: typeof window !== 'undefined' ? window.location.pathname : undefined,
  };
  try {
    void fetch(`${env.apiBaseUrl}/client-errors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify(body),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // No fetch, or it threw at once: nothing to report with
  }
}

let installed = false;

/** Uncaught errors and rejected promises of the page, reported once each (#704). Called once at start. */
export function installClientErrorReporting(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', event => reportClientError(event.error ?? event.message, 'error'));
  window.addEventListener('unhandledrejection', event => reportClientError(event.reason, 'rejection'));
}
