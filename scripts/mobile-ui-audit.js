#!/usr/bin/env node
/*
 * Mobile UI screenshot audit for the Kapelka webapp: one screenshot per screen and the sizes of its header and buttons.
 *
 * Usage (the server must already run, outside production, with the webapp built — the script starts nothing):
 *   TELEGRAM_USER_ID=<test Telegram id> BASE_URL=http://127.0.0.1:3100 npm run design:audit
 *   TELEGRAM_USER_ID=<id> VIEWPORT_WIDTH=390 VIEWPORT_HEIGHT=844 npm run design:audit
 *   TELEGRAM_USER_ID=<id> ROUTES=/add,/more npm run design:audit
 *   TELEGRAM_USER_ID=<id> SCROLL_TO=bottom npm run design:audit
 *   AUTH_MODE=none npm run design:audit   # signed out: the login screen
 *
 * Signing in (#395): there is no guest since #206, and a headless browser has neither Telegram's initData nor a session
 * cookie the bot confirmed. So `AUTH_MODE=dev` (the default) adds `X-Dev-User-Id: TELEGRAM_USER_ID` to the requests to
 * BASE_URL's `/api`; the webapp's `GET /api/auth/session` then answers that user and the screens open signed in. The
 * server takes the header only outside production and only from this machine (`requireAuth`); with
 * ALLOWED_TELEGRAM_IDS set the id must be in it. TELEGRAM_USER_ID has no default: take a test id, not a real user's —
 * the server creates the user on the first request, and the screens show that user's records. Take an id that has
 * passed the first start: a new user gets the first-start screen on every route instead of the screen itself.
 * AUTH_MODE=dev refuses a BASE_URL that is not on this machine (localhost, 127.0.0.1, [::1]): the server would not take
 * the header there, and every screen would be a 401.
 */

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const AUTH_MODES = ['dev', 'none'];
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/**
 * Playwright's own Chromium; when it is not downloaded, the installed Google Chrome or the browser CHROMIUM_PATH names —
 * as scripts/render-sign-png.js does.
 */
async function launchBrowser() {
  if (process.env.CHROMIUM_PATH) return chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
  try {
    return await chromium.launch({ headless: true });
  } catch (error) {
    if (!fs.existsSync(CHROME)) throw error;
    return chromium.launch({ headless: true, executablePath: CHROME });
  }
}

const baseUrl = process.env.BASE_URL || 'http://127.0.0.1:3000';
const baseOrigin = new URL(baseUrl).origin;
const LOCAL_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'];
const width = Number(process.env.VIEWPORT_WIDTH || 390);
const height = Number(process.env.VIEWPORT_HEIGHT || 844);
const authMode = process.env.AUTH_MODE || 'dev';
const telegramUserId = (process.env.TELEGRAM_USER_ID || '').trim();
const scrollTo = process.env.SCROLL_TO || 'top';
const outDir = process.env.OUT_DIR || path.resolve(process.cwd(), 'tmp/mobile-ui-audit');

if (!AUTH_MODES.includes(authMode)) {
  throw new Error(`Unsupported AUTH_MODE: ${authMode}. Known: ${AUTH_MODES.join(', ')} (there is no guest since #206)`);
}
if (authMode === 'dev' && !/^\d+$/.test(telegramUserId)) {
  throw new Error('AUTH_MODE=dev needs TELEGRAM_USER_ID, a test Telegram id (digits); AUTH_MODE=none audits signed out');
}
if (authMode === 'dev' && !LOCAL_HOSTNAMES.includes(new URL(baseUrl).hostname)) {
  throw new Error(
    `AUTH_MODE=dev works only with a server on this machine (${LOCAL_HOSTNAMES.join(', ')}), not ${baseOrigin}: ` +
      'the server takes X-Dev-User-Id only from this machine. Use AUTH_MODE=none to audit signed out'
  );
}

const defaultRoutes = [
  { name: 'home', path: '/' },
  { name: 'transactions', path: '/transactions' },
  { name: 'more', path: '/more' },
  { name: 'manual-entry', path: '/add' },
  { name: 'analytics', path: '/analytics' },
];

const requestedPaths = (process.env.ROUTES || '')
  .split(',')
  .map((routePath) => routePath.trim())
  .filter(Boolean);
const routes = requestedPaths.length
  ? defaultRoutes.filter((route) => requestedPaths.includes(route.path) || requestedPaths.includes(route.name))
  : defaultRoutes;

if (requestedPaths.length && routes.length !== requestedPaths.length) {
  const known = defaultRoutes.flatMap((route) => [route.path, route.name]).join(', ');
  throw new Error(`Unknown ROUTES entry. Requested: ${requestedPaths.join(', ')}. Known: ${known}`);
}

(async () => {
  fs.mkdirSync(path.join(outDir, 'screenshots'), { recursive: true });

  const browser = await launchBrowser();
  const results = [];

  for (const route of routes) {
    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });

    if (authMode === 'dev') {
      // Only the API of BASE_URL gets the header, not other sites. route.fetch() carries it to the server;
      // route.continue({ headers }) lost it (docs/tasks/archive/ft-042-072-relaunch.md)
      await page.route('**/api/**', async (routeRequest) => {
        const request = routeRequest.request();
        if (new URL(request.url()).origin !== baseOrigin) {
          await routeRequest.continue();
          return;
        }
        const response = await routeRequest.fetch({
          headers: { ...request.headers(), 'x-dev-user-id': telegramUserId },
        });
        await routeRequest.fulfill({ response });
      });
    }

    const consoleErrors = [];
    const badResponses = [];
    const authFailures = [];

    page.on('console', (msg) => {
      // Signed out, the browser reports the expected 401 of the session check as a console error too
      const expectedSignedOut = authMode === 'none' && msg.text().includes('status of 401');
      if (msg.type() === 'error' && !expectedSignedOut) consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));
    page.on('response', (res) => {
      const url = res.url();
      // Signed out, the webapp's 401 of GET /api/auth/session is the expected answer, not a fault
      const expectedSignedOut = authMode === 'none' && res.status() === 401;
      if (res.status() >= 400 && !expectedSignedOut && !url.includes('favicon') && !url.includes('manifest')) {
        badResponses.push(`${res.status()} ${url}`);
        if (res.status() === 401) authFailures.push(`401 ${url}`);
      }
    });

    const url = `${baseUrl}${route.path}`;
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    await page.waitForTimeout(700);

    if (scrollTo === 'bottom') {
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await page.waitForTimeout(300);
    } else if (scrollTo !== 'top') {
      throw new Error(`Unsupported SCROLL_TO value: ${scrollTo}`);
    }

    const screenshot = path.join(outDir, 'screenshots', `${route.name}-${width}.png`);
    await page.screenshot({ path: screenshot, fullPage: false });

    const metrics = await page.evaluate((routeName) => {
      const rectOf = (selector) => {
        const el = document.querySelector(selector);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {
          x: Math.round(r.x * 10) / 10,
          y: Math.round(r.y * 10) / 10,
          w: Math.round(r.width * 10) / 10,
          h: Math.round(r.height * 10) / 10,
        };
      };

      // No bottom bar since FT-110: Home's header carries the round «Ещё», nested screens a round «Назад»
      // (outside Telegram). Both are 48/44px circles; null when the screen has none.
      const moreLink = rectOf('header a[aria-label="Ещё"]');
      const backButton = rectOf('button[aria-label="Назад"]');

      const actions = [...document.querySelectorAll('button,a')].map((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return {
          text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80),
          aria: el.getAttribute('aria-label'),
          x: Math.round(r.x),
          y: Math.round(r.y),
          w: Math.round(r.width),
          h: Math.round(r.height),
          pos: cs.position,
          display: cs.display,
        };
      }).filter((item) => item.pos === 'fixed' || item.y > innerHeight - 150);

      return {
        routeName,
        path: location.pathname,
        viewport: { w: innerWidth, h: innerHeight },
        scroll: {
          y: scrollY,
          h: document.documentElement.scrollHeight,
          canScroll: document.documentElement.scrollHeight > innerHeight + 2,
        },
        h1: rectOf('h1'),
        tabList: rectOf('[role="tablist"]'),
        moreLink,
        backButton,
        bottomActions: actions,
      };
    }, route.name);

    results.push({ route, url, screenshot, consoleErrors, badResponses, authFailures, metrics });
    await page.close();
  }

  await browser.close();

  const metricsPath = path.join(outDir, 'metrics.json');
  fs.writeFileSync(metricsPath, JSON.stringify(results, null, 2));

  const summary = results.map((result) => ({
    route: result.route.path,
    screenshot: result.screenshot,
    consoleErrors: result.consoleErrors.length,
    badResponses: result.badResponses,
    authFailures: result.authFailures,
    h1: result.metrics.h1,
    tabList: result.metrics.tabList,
    moreLink: result.metrics.moreLink,
    backButton: result.metrics.backButton,
    scroll: result.metrics.scroll,
  }));

  const issueCount = results.reduce(
    (count, result) => count + result.consoleErrors.length + result.badResponses.length + result.authFailures.length,
    0
  );

  console.log(JSON.stringify({ baseUrl, viewport: { width, height }, authMode, scrollTo, outDir, metricsPath, issueCount, summary }, null, 2));

  if (issueCount > 0) {
    process.exitCode = 1;
  }
})();
