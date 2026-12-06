import { NextFunction, Request, Response } from 'express';
import { requestIdFrom, runWithRequestContext } from '../../../../shared/infrastructure/logging';

export const REQUEST_ID_HEADER = 'X-Request-Id';

/**
 * The request's id (#701): the client's `X-Request-Id` when it looks like an id, otherwise a new one. Every answer
 * carries it in the same header, and every journal line of the request has it (the logger reads it from the request
 * context), so the id a client shows with an error leads to that request's lines. In the header only, not in the
 * bodies: one place for every answer — a success, a refusal, a parser's 413 — and the bodies stay as the clients know
 * them.
 */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const requestId = requestIdFrom(req.get(REQUEST_ID_HEADER));
  res.locals.requestId = requestId;
  res.setHeader(REQUEST_ID_HEADER, requestId);
  runWithRequestContext({ requestId }, next);
}
