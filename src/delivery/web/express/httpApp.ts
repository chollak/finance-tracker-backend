import compression from 'compression';
import express, { ErrorRequestHandler, Express, RequestHandler, Response } from 'express';
import fs from 'fs';
import { ServerResponse, STATUS_CODES } from 'http';
import path from 'path';
import { webAppSecurityHeaders } from './webAppSecurityHeaders';

/** A file named by its content never changes under that name: the browser keeps it for good (#380). */
const KEEP_FOR_GOOD = 'public, max-age=31536000, immutable';
/** Vite's `[name]-[hash]`: eight base64url characters before the extension — `index-BLbtmfHV.js`. */
const CONTENT_HASH_IN_NAME = /-[\w-]{8}\.\w+$/;

/**
 * Cache-Control of the web app's files (#380). What Vite builds into `assets/` is named by its content, so a new version
 * is a new name and such a file is kept for good; before, every file was `max-age=0`, and the Mini App without a
 * service worker (Telegram on the iPhone) asked the server about each of them on every open. Both checks: a file Vite
 * copies as is from `webapp/public/assets/` lands in the same folder without a hash and would never be updated.
 * Everything else keeps express.static's `public, max-age=0` — index.html, the manifest, the service worker and the
 * icons reach the phone on the first open after an update. Only a file that is there gets here: a chunk gone with an
 * update falls through to `assetNotInBuild`.
 */
function webAppCacheHeaders(webAppPath: string): (res: ServerResponse, filePath: string) => void {
  const assetsDir = path.resolve(webAppPath, 'assets') + path.sep;
  return (res, filePath) => {
    if (filePath.startsWith(assetsDir) && CONTENT_HASH_IN_NAME.test(path.basename(filePath))) {
      res.setHeader('Cache-Control', KEEP_FOR_GOOD);
    }
  };
}

/** What the web app's build compresses ahead (webapp/vite.config.ts, `precompress`): text, not fonts or pictures. */
const PRECOMPRESSED_TYPES = /\.(js|mjs|css|svg|json|webmanifest|html)$/i;
/** The file next to the original with its compressed copy, in the order the server prefers them. */
const ENCODINGS = [
  { name: 'br', suffix: '.br' },
  { name: 'gzip', suffix: '.gz' },
] as const;

/**
 * The compressed copy of a web app file (#828). The build puts `name.js.br` and `name.js.gz` next to `name.js`; the
 * Mini App opens from Uzbekistan on a server in Germany, and brotli makes its JS about 4 times smaller on the wire. Same
 * headers as the original — type by the original's extension, its Cache-Control (`immutable` for a hashed file of
 * `assets/`) — plus `Content-Encoding` and `Vary: Accept-Encoding`. No copy, a client that takes neither, or a copy gone
 * at the swap (scripts/build-webapp.js): the original, as before, through express.static.
 */
function precompressed(webAppPath: string, cacheHeaders: (res: ServerResponse, filePath: string) => void): RequestHandler {
  const root = path.resolve(webAppPath);
  return (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !PRECOMPRESSED_TYPES.test(req.path)) {
      next();
      return;
    }
    res.vary('Accept-Encoding');
    let relative: string;
    try {
      relative = decodeURIComponent(req.path);
    } catch {
      next();
      return;
    }
    const original = path.resolve(root, `.${relative}`);
    if (!original.startsWith(root + path.sep) || relative.includes('\0')) {
      next();
      return;
    }
    // Brotli before gzip whatever order the browser lists them in (`gzip, deflate, br`): both are fine to it
    const taken = ENCODINGS.filter(encoding => req.acceptsEncodings(encoding.name) === encoding.name);
    const tryNext = (index: number): void => {
      const encoding = taken[index];
      if (!encoding) {
        next();
        return;
      }
      const copy = original + encoding.suffix;
      fs.stat(copy, (statError, stat) => {
        if (statError || !stat.isFile()) {
          tryNext(index + 1);
          return;
        }
        res.type(path.extname(original));
        res.setHeader('Content-Encoding', encoding.name);
        cacheHeaders(res, original);
        // express.static's `public, max-age=0` unless cacheHeaders set `immutable`: send keeps a Cache-Control already set
        res.sendFile(copy, { dotfiles: 'deny' }, error => {
          if (!error) return;
          if (res.headersSent) {
            next(error);
            return;
          }
          // Gone between stat and open (the swap): the original answers, without the copy's headers
          for (const header of ['Content-Encoding', 'Content-Type', 'Cache-Control', 'ETag', 'Last-Modified', 'Content-Length']) {
            res.removeHeader(header);
          }
          next();
        });
      });
    };
    tryNext(0);
  };
}

/**
 * A file of `assets/` the server cannot give: nothing in the answer for a cache to keep or to ask about again — no
 * validators, and `end` rather than `send`, which would add an ETag of its own. `no-store`: the name may be served
 * again a moment later (after the swap) or with a rollback. The file's length and range go too: with the old file's
 * Content-Length the answer hung, or its extra bytes broke the next answer on a kept-alive connection; Node sizes this
 * one itself.
 */
function answerWithoutFile(res: Response, status: number): void {
  for (const header of ['ETag', 'Last-Modified', 'Content-Length', 'Content-Range']) res.removeHeader(header);
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).type('text/plain').end(STATUS_CODES[status]);
}

/**
 * A file of `assets/` that is not in the build — a chunk of the version before an update — is 404 (#380). As a page of
 * the web app it got index.html with 200, and the service worker's CacheFirst for `.js` (vite.config.ts) kept that HTML
 * as the chunk; the import failed either way.
 */
const assetNotInBuild: RequestHandler = (_req, res) => answerWithoutFile(res, 404);

/**
 * A file of `assets/` found but not read — at the moment of the swap (scripts/build-webapp.js) express.static stats it
 * in the old folder and opens it after the rename. serve-static passes that error on with `immutable`, ETag and
 * Last-Modified already set for the file; sent as they were, the phone would keep the 404 for good under a name the new
 * build may have too. Answered like a file that is not there (#380).
 */
const assetNotRead: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const failure = err as { statusCode?: number; status?: number } | undefined;
  answerWithoutFile(res, failure?.statusCode ?? failure?.status ?? 500);
};

/**
 * The HTTP app of the live instance: the API under `/api` and the web app on the root. Built here rather than in
 * `src/index.ts`, so the tests check what the server answers (#272).
 *
 * - No `X-Powered-By: Express`: it tells a scanner what to try and nobody else anything.
 * - No `/webapp/*` redirect any more. It put the rest of the path into `Location`, so `/webapp//evil.example` and
 *   `/webapp/\evil.example` sent the browser to another site from Kapelka's address. The web app moved to the root long
 *   ago: the bot builds its links from the root of `WEB_APP_URL`, and nothing in `src`, `scripts` or `ops` uses the old
 *   path. Such a path is now a page of the web app like any other — its index.html.
 */
export function createHttpApp(api: RequestHandler, webAppPath: string): Express {
  const app = express();
  app.disable('x-powered-by');

  // Trust the first proxy (`tailscale serve`, cloudflared): the rate limits count by the client's address
  // See: https://expressjs.com/en/guide/behind-proxies.html
  app.set('trust proxy', 1);

  // JSON over 1 KB goes compressed (#828): the history and analytics of a month are tens of KB. No answer of the API
  // is a stream, so nothing waits on the compressor's buffer
  app.use('/api', compression({ threshold: 1024 }), api);
  // Everything outside the API — index.html, the build's files — with the web app's security headers (#832)
  app.use(webAppSecurityHeaders(webAppPath, process.env.NODE_ENV === 'production'));

  // The web app on the root; every other path is one of its pages (client-side routes)
  const cacheHeaders = webAppCacheHeaders(webAppPath);
  app.use('/', precompressed(webAppPath, cacheHeaders));
  app.use('/', express.static(webAppPath, { setHeaders: cacheHeaders }));
  app.use('/assets', assetNotInBuild, assetNotRead);
  app.get('*', (_req, res) => {
    res.sendFile(path.join(webAppPath, 'index.html'));
  });

  return app;
}
