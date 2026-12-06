import { execSync } from 'child_process';
import * as Sentry from '@sentry/node';
import type { ErrorEvent } from '@sentry/node';
import { setErrorSink } from '../logging';
import { redactContext, redactText } from '../logging/redact';

export const ERROR_TRACKING_SINK = 'errorTracking';

/**
 * The error tracker (#704): every `error` line of the journal, with its stack, as an event of a Sentry-compatible service
 * (Better Stack Errors; sentry.io takes the same DSN format). Off unless ERROR_TRACKING_DSN is set, and always under Jest.
 *
 * What leaves the server is what the journal already holds, masked again here: the line's message and category, the
 * error's name, message and stack, the request's id and the release. Not sent: the request (its body, query, headers,
 * cookies — only the method and the path stay), breadcrumbs (an HTTP one holds a Telegram file link with the bot's
 * token), the user, the host's name, the line's context. No tracing, no profiling: errors only, so the SDK's
 * OpenTelemetry instrumentation is not loaded either (`defaultIntegrations: false`).
 */
export function startErrorTracking(env: NodeJS.ProcessEnv = process.env): boolean {
  const dsn = env.ERROR_TRACKING_DSN?.trim();
  if (!dsn || env.NODE_ENV === 'test') return false;

  Sentry.init({
    dsn,
    release: env.KAPELKA_RELEASE?.trim() || currentCommit(),
    environment: env.NODE_ENV || 'development',
    serverName: 'kapelka',
    sendDefaultPii: false,
    defaultIntegrations: false,
    integrations: [Sentry.linkedErrorsIntegration(), Sentry.contextLinesIntegration()],
    maxBreadcrumbs: 0,
    beforeBreadcrumb: () => null,
    beforeSend: event => scrubEvent(event),
  });

  setErrorSink(ERROR_TRACKING_SINK, entry => {
    const error = entry.error ?? new Error(entry.message);
    Sentry.captureException(error, {
      tags: { category: entry.category, ...(entry.requestId ? { requestId: entry.requestId } : {}) },
      extra: { logMessage: entry.message },
    });
  });
  return true;
}

/** Waits, at most `timeoutMs`, for the events still being sent: before the process exits on a crash. */
export async function flushErrorTracking(timeoutMs = 2000): Promise<void> {
  if (Sentry.getClient()) await Sentry.flush(timeoutMs).catch(() => undefined);
}

function currentCommit(): string | undefined {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).toString().trim() || undefined;
  } catch {
    return undefined;
  }
}

/** The path of a URL without its query and fragment: the history search sends what the user looks for in `?q=` (#269). */
function pathOnly(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url, 'http://kapelka').pathname;
  } catch {
    return url.split(/[?#]/)[0];
  }
}

/** The event as it may leave the server: see startErrorTracking. Exported for its test. */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  const scrubbed: ErrorEvent = { ...event };
  scrubbed.request = event.request ? { method: event.request.method, url: pathOnly(event.request.url) } : undefined;
  delete scrubbed.user;
  delete scrubbed.breadcrumbs;
  scrubbed.server_name = 'kapelka';
  if (scrubbed.message) scrubbed.message = redactText(scrubbed.message);
  if (scrubbed.extra) scrubbed.extra = redactContext(scrubbed.extra);
  if (scrubbed.exception?.values) {
    scrubbed.exception = {
      ...scrubbed.exception,
      values: scrubbed.exception.values.map(value => ({
        ...value,
        value: value.value === undefined ? undefined : redactText(value.value),
        stacktrace: value.stacktrace && {
          ...value.stacktrace,
          frames: value.stacktrace.frames?.map(frame => {
            const { vars: _vars, ...rest } = frame;
            return rest;
          }),
        },
      })),
    };
  }
  return scrubbed;
}
