import { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * An async route or middleware for Express 4 (#839), which does not wait for the promise a handler returns: a throw
 * after its first `await` — outside the handler's own try/catch — was an unhandled rejection, and `src/index.ts` ends
 * the process on one (systemd starts it again; every request in flight is lost). Wrapped, the error goes to `next`:
 * the API's `errorHandler` answers 500 and logs it, the process lives on.
 */
export function asyncHandler<Req extends Request = Request>(
  handler: (req: Req, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    handler(req as Req, res, next).catch(next);
  };
}
