import type { ApiError } from './types';

/** The header that names a request on both sides (#701, #708). */
export const REQUEST_ID_HEADER = 'X-Request-Id';

/**
 * A new id for a request (#708): 16 hex characters, inside what the server keeps (8–64 of `[A-Za-z0-9_-]`). Sent with
 * every request, so even an error the server answered without the header, or a write given up after `timeoutMs`, has
 * an id to look for in the log.
 */
export function newRequestId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The request's id in an error the server answered (#708); none for «no connection», which the server never saw. */
export function requestIdOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { requestId, statusCode } = error as ApiError;
  return typeof requestId === 'string' && requestId !== '' && (statusCode ?? 0) > 0 ? requestId : undefined;
}
