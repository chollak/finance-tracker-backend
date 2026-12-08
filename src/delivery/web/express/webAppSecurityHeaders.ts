import { createHash } from 'crypto';
import { RequestHandler } from 'express';
import fs from 'fs';
import path from 'path';

/**
 * Where the Mini App may be shown in a frame (#832): Telegram Web (web.telegram.org, its K and A versions) and
 * Telegram's own pages. The phone and desktop apps show it in a WebView of their own, which is not a frame.
 */
const FRAME_ANCESTORS = ["'self'", 'https://web.telegram.org', 'https://*.telegram.org'];
/** The SDK the Mini App loads before anything else (webapp/index.html). */
const TELEGRAM_SDK = 'https://telegram.org';

/** sha256 of each inline `<script>` of index.html — the theme before the first paint (FT-092) — as CSP names them. */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  for (const match of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    hashes.push(`'sha256-${createHash('sha256').update(match[1], 'utf8').digest('base64')}'`);
  }
  return hashes;
}

/**
 * The Content-Security-Policy of the web app (#832): its own files and API only, the Telegram SDK, and the inline
 * scripts of this build by hash — an injected `<script>` or a script from elsewhere does not run. Styles allow inline
 * `style=""`: React sets them on elements. `blob:` and `data:` pictures: the CSV download and Vite's small inlined
 * assets.
 */
export function webAppContentSecurityPolicy(inlineHashes: readonly string[]): string {
  return [
    "default-src 'self'",
    `script-src 'self' ${TELEGRAM_SDK} ${inlineHashes.join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${FRAME_ANCESTORS.join(' ')}`,
  ].join('; ');
}

/**
 * Headers of every answer outside `/api` — index.html, the build's files, a 404 of `assets/` (#832). The API sets its
 * own stricter ones (`securityHeaders`, errorMiddleware.ts).
 *
 * The policy is made from the index.html being served: a new build (scripts/build-webapp.js swaps the folder) has its
 * own inline script, so it is read again when the file changes. Without index.html (no build yet) there is no inline
 * script to allow.
 */
export function webAppSecurityHeaders(webAppPath: string, production: boolean): RequestHandler {
  const indexFile = path.join(webAppPath, 'index.html');
  let cached: { mtimeMs: number; policy: string } | null = null;
  const policy = (): string => {
    let mtimeMs = -1;
    try {
      mtimeMs = fs.statSync(indexFile).mtimeMs;
    } catch {
      // no build: the policy without hashes
    }
    if (cached?.mtimeMs !== mtimeMs) {
      let html = '';
      try {
        html = mtimeMs >= 0 ? fs.readFileSync(indexFile, 'utf8') : '';
      } catch {
        html = '';
      }
      cached = { mtimeMs, policy: webAppContentSecurityPolicy(inlineScriptHashes(html)) };
    }
    return cached.policy;
  };

  return (_req, res, next) => {
    res.setHeader('Content-Security-Policy', policy());
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // Of the device, at most the microphone, and only for the app's own pages
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=(), payment=(), usb=()');
    // Served only over HTTPS in production (Tailscale serve, Funnel): the browser keeps to it for a year
    if (production) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  };
}
