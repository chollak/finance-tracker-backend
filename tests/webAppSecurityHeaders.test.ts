import 'reflect-metadata';
import { createHash } from 'crypto';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createHttpApp } from '../src/delivery/web/express/httpApp';
import { inlineScriptHashes } from '../src/delivery/web/express/webAppSecurityHeaders';
import { securityHeaders } from '../src/delivery/web/express/middleware/errorMiddleware';
import { listenOnLoopback, LoopbackServer } from './helpers/testServer';

/**
 * #832: the Mini App, open on the internet through Funnel, answers with a Content-Security-Policy and the other headers
 * of OWASP's list — not only its errors. The inline script of index.html (the theme before the first paint) is allowed
 * by its hash, so a script injected into the page does not run; the policy follows a new build.
 */

const THEME_SCRIPT = "document.documentElement.dataset.theme = 'light';";
const indexHtml = (script: string) =>
  `<!doctype html><title>Kapelka</title><script src="https://telegram.org/js/telegram-web-app.js"></script>` +
  `<script>${script}</script><script type="module" crossorigin src="/assets/index-BLbtmfHV.js"></script>`;
const hashOf = (script: string) => `'sha256-${createHash('sha256').update(script).digest('base64')}'`;

describe('security headers of the web app (#832)', () => {
  let webAppDir: string;
  let server: LoopbackServer;

  beforeAll(async () => {
    webAppDir = fs.mkdtempSync(path.join(os.tmpdir(), '832-webapp-'));
    fs.mkdirSync(path.join(webAppDir, 'assets'));
    fs.writeFileSync(path.join(webAppDir, 'index.html'), indexHtml(THEME_SCRIPT));
    fs.writeFileSync(path.join(webAppDir, 'assets', 'index-BLbtmfHV.js'), 'export {}');
    const api = express.Router();
    api.use(securityHeaders);
    api.get('/ping', (_req, res) => {
      res.json({ success: true });
    });
    server = await listenOnLoopback(createHttpApp(api, webAppDir));
  });

  afterAll(async () => {
    await server.close();
    fs.rmSync(webAppDir, { recursive: true, force: true });
  });

  const get = (requestPath: string) => fetch(`${server.baseUrl}${requestPath}`);

  it.each(['/', '/settings', '/assets/index-BLbtmfHV.js', '/assets/gone-Abcdef12.js'])('%s carries the headers', async requestPath => {
    const res = await get(requestPath);

    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('permissions-policy')).toContain('microphone=(self)');
    expect(res.headers.get('permissions-policy')).toContain('camera=()');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'self' https://web.telegram.org");
  });

  it('the policy lets the app, the Telegram SDK and the theme script run — nothing else', async () => {
    const policy = (await get('/')).headers.get('content-security-policy')!;
    const directive = (name: string) => policy.split('; ').find(part => part.startsWith(`${name} `));

    expect(directive('default-src')).toBe("default-src 'self'");
    expect(directive('script-src')).toBe(`script-src 'self' https://telegram.org ${hashOf(THEME_SCRIPT)}`);
    expect(directive('connect-src')).toBe("connect-src 'self'");
    expect(directive('object-src')).toBe("object-src 'none'");
    expect(policy).not.toContain("'unsafe-eval'");
    expect(directive('script-src')).not.toContain("'unsafe-inline'");
  });

  it('a new build with another inline script gets its hash', async () => {
    const next = "document.documentElement.dataset.theme = 'dark';";
    const file = path.join(webAppDir, 'index.html');
    fs.writeFileSync(file, indexHtml(next));
    const later = new Date(Date.now() + 5_000);
    fs.utimesSync(file, later, later);

    const policy = (await get('/')).headers.get('content-security-policy')!;
    expect(policy).toContain(hashOf(next));
    expect(policy).not.toContain(hashOf(THEME_SCRIPT));
  });

  it('only inline scripts are hashed, not those loaded by src', () => {
    expect(inlineScriptHashes(indexHtml(THEME_SCRIPT))).toEqual([hashOf(THEME_SCRIPT)]);
    expect(inlineScriptHashes('<script id="vite-plugin-pwa:register-sw" src="/registerSW.js"></script>')).toEqual([]);
  });

  it('the API keeps its own stricter policy', async () => {
    const res = await get('/api/ping');

    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });
});
