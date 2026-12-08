#!/usr/bin/env node
/**
 * `npm run check:bundle` (#829): the Mini App's size on the wire has a ceiling. The Mini App is the way in for new
 * people, from Uzbekistan to a server in Germany; a new dependency could double its first load unnoticed —
 * `chunkSizeWarningLimit` in vite.config.ts only warns. Reads the build in `public/webapp` (run after
 * `npm run build:webapp`, as `verify` does) and measures each file brotli-compressed, as the server sends it (#828):
 *
 * - entry — the chunk index.html starts (`<script type="module">`);
 * - start — everything index.html loads before the first screen: the entry, its modulepreloads and the CSS;
 * - largest chunk — the biggest file of `assets/`, whichever it is;
 * - all — every JS and CSS file of `assets/`.
 *
 * Fails when one goes over its limit in `webapp/bundle-budget.json` and prints every file of what grew. A limit is
 * raised on purpose, in that file, with the reason in the PR (docs/knowledge-base/08-development/commands.md).
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const BUILD = process.env.CHECK_BUNDLE_DIR || path.join(ROOT, 'public', 'webapp');
const BUDGET_FILE = process.env.CHECK_BUNDLE_BUDGET || path.join(ROOT, 'webapp', 'bundle-budget.json');

const kb = (bytes) => `${(bytes / 1024).toFixed(1)} КБ`;

const sizes = new Map();
function brotliSize(relative) {
  if (!sizes.has(relative)) {
    const content = fs.readFileSync(path.join(BUILD, relative));
    sizes.set(relative, zlib.brotliCompressSync(content, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } }).length);
  }
  return sizes.get(relative);
}

function main() {
  if (!fs.existsSync(path.join(BUILD, 'index.html'))) {
    console.error(`check:bundle: нет сборки в ${path.relative(ROOT, BUILD)} — сначала npm run build:webapp`);
    process.exit(2);
  }
  const budget = JSON.parse(fs.readFileSync(BUDGET_FILE, 'utf8'));
  const html = fs.readFileSync(path.join(BUILD, 'index.html'), 'utf8');
  const local = (url) => url.replace(/^\//, '');
  const entries = [...html.matchAll(/<script[^>]*type="module"[^>]*src="(\/assets\/[^"]+)"/g)].map((m) => local(m[1]));
  if (entries.length !== 1) {
    console.error(`check:bundle: в index.html ожидался один <script type="module"> из assets/, найдено ${entries.length}`);
    process.exit(2);
  }
  const preloads = [...html.matchAll(/<link[^>]*rel="(?:modulepreload|stylesheet)"[^>]*href="(\/assets\/[^"]+)"/g)].map((m) => local(m[1]));
  const start = [...new Set([...entries, ...preloads])];
  const assets = fs
    .readdirSync(path.join(BUILD, 'assets'))
    .filter((name) => /\.(js|css)$/.test(name))
    .map((name) => `assets/${name}`);
  const largest = assets.reduce((big, file) => (brotliSize(file) > brotliSize(big) ? file : big), assets[0]);

  const measures = [
    { key: 'entryBytes', label: 'входной чанк', files: entries },
    { key: 'startBytes', label: 'стартовая загрузка', files: start },
    { key: 'largestChunkBytes', label: 'самый большой файл', files: [largest] },
    { key: 'allBytes', label: 'весь JS и CSS', files: assets },
  ];

  let failed = false;
  for (const measure of measures) {
    const limit = budget[measure.key];
    if (typeof limit !== 'number') {
      console.error(`check:bundle: в ${path.basename(BUDGET_FILE)} нет числа ${measure.key}`);
      process.exit(2);
    }
    const total = measure.files.reduce((sum, file) => sum + brotliSize(file), 0);
    const over = total > limit;
    failed ||= over;
    console.log(`${over ? '✗' : '✓'} ${measure.label}: ${kb(total)} из ${kb(limit)} (brotli)`);
    if (over) {
      const listed = [...measure.files].sort((a, b) => brotliSize(b) - brotliSize(a)).slice(0, 10);
      for (const file of listed) console.log(`    ${kb(brotliSize(file)).padStart(10)}  ${file}`);
    }
  }
  if (failed) {
    console.error(
      '\ncheck:bundle: Mini App вырос сверх бюджета. Уменьшите (ленивая загрузка, другая зависимость) или поднимите ' +
        `предел в webapp/bundle-budget.json осознанно, с причиной в PR.`
    );
    process.exit(1);
  }
}

main();
