import type winston from 'winston';
import { Logtail } from '@logtail/node';
import { LogtailTransport } from '@logtail/winston';

/**
 * The journal to Better Stack Logs (#705), straight from the app: the lines Winston writes — already masked by the
 * logger (#269) — go over HTTPS too, so the owner and Claude (through the Better Stack connector) search them by
 * `requestId`, category and time; the server itself sits in the tailnet and nobody reads its journal by hand.
 *
 * On only with LOGS_SOURCE_TOKEN (and LOGS_INGEST_HOST, the source's «Ingesting host»), never under Jest; `debug` lines
 * stay home. A failed send is dropped quietly: shipping never stops the app or loops into the journal.
 */
export interface LogShipping {
  transport: winston.transport;
  /** Sends what is batched: before the process exits. */
  flush(): Promise<void>;
}

export function logShipping(env: NodeJS.ProcessEnv = process.env): LogShipping | null {
  const token = env.LOGS_SOURCE_TOKEN?.trim();
  if (!token || env.NODE_ENV === 'test') return null;
  const host = env.LOGS_INGEST_HOST?.trim();
  const logtail = new Logtail(token, {
    ...(host ? { endpoint: host.startsWith('http') ? host : `https://${host}` } : {}),
    ignoreExceptions: true,
    captureStackContext: false,
    sendLogsToConsoleOutput: false,
  });
  return {
    transport: new LogtailTransport(logtail, { level: 'info' }),
    flush: () => logtail.flush().catch(() => undefined),
  };
}
