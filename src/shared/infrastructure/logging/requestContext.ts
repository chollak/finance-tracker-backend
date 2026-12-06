import { AsyncLocalStorage } from 'async_hooks';
import { randomUUID } from 'crypto';

/**
 * The request a line of the journal belongs to (#701). An HTTP request and a Telegram update each run inside their own
 * context; the logger adds its `requestId` to every line written inside, so the lines of one request — the HTTP line,
 * the use case, the error — are found by one id, and the user's «что-то пошло не так» names it.
 */
export interface RequestContext {
  requestId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** A `X-Request-Id` the client sent is taken only when it looks like an id: no spaces, no text, at most 64 characters. */
const CLIENT_REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;

/** The client's id when it looks like one, otherwise a new one. */
export function requestIdFrom(header: unknown): string {
  return typeof header === 'string' && CLIENT_REQUEST_ID.test(header) ? header : randomUUID();
}

/** Runs `fn` inside the context: every line logged from it, however deep in promises, carries the id. */
export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

/** The context of the code running now; undefined outside a request (startup, schedulers). */
export function currentRequestContext(): RequestContext | undefined {
  return storage.getStore();
}
