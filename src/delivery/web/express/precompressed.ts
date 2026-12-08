import { RequestHandler } from 'express';
import fs from 'fs';
import path from 'path';

/**
 * The files `npm run build:webapp` keeps compressed next to themselves (#828, scripts/build-webapp.js): `<file>.br` and
 * `<file>.gz`. Only text — fonts and pictures are compressed already.
 */
export const PRECOMPRESSED_EXTENSIONS = ['.js', '.mjs', '.css', '.html', '.svg', '.json', '.webmanifest', '.txt'];

const ENCODINGS = [
  { name: 'br', suffix: '.br' },
  { name: 'gzip', suffix: '.gz' },
] as const;

/**
 * Serves a file of the web app from its compressed copy when the browser takes that encoding (#828): Brotli first, then
 * gzip; else, or without a copy, the file itself by `express.static`, as before. The answer is the file's — its type,
 * and through `setHeaders` its Cache-Control (#380) — with `Content-Encoding` and `Vary: Accept-Encoding`. Nothing is
 * compressed per request: the Mini App's first open from Uzbekistan gets the build's smallest bytes at no CPU cost.
 */
export function precompressedFiles(
  webAppPath: string,
  setHeaders: (res: Parameters<RequestHandler>[1], filePath: string) => void
): RequestHandler {
  const root = path.resolve(webAppPath) + path.sep;
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const extension = path.extname(req.path).toLowerCase();
    if (!PRECOMPRESSED_EXTENSIONS.includes(extension)) return next();
    let requested: string;
    try {
      requested = decodeURIComponent(req.path);
    } catch {
      return next();
    }
    const file = path.resolve(root, `.${path.posix.normalize(requested)}`);
    // Never outside the build: «..» and the like are left to express.static, which refuses them
    if (!file.startsWith(root) || requested.includes('\0')) return next();

    res.vary('Accept-Encoding');
    // Brotli whenever the browser takes it, whatever order it lists them in: its copy is the smallest
    const encoding = ENCODINGS.find(candidate => req.acceptsEncodings(candidate.name) === candidate.name);
    if (!encoding || !fs.existsSync(file + encoding.suffix) || !fs.existsSync(file)) return next();

    res.setHeader('Content-Encoding', encoding.name);
    res.type(extension);
    setHeaders(res, file);
    res.sendFile(file + encoding.suffix, { acceptRanges: false, cacheControl: !res.getHeader('Cache-Control') }, error => {
      if (!error) return;
      // Gone between the check and the read (the swap of a build, scripts/build-webapp.js): the file itself is tried
      if (!res.headersSent) {
        res.removeHeader('Content-Encoding');
        res.removeHeader('Content-Type');
        res.removeHeader('Cache-Control');
        next();
      }
    });
  };
}
