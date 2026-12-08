#!/usr/bin/env node
/**
 * `npm run build:webapp` (#380): Vite builds the web app into public/webapp.next, then that folder takes the place of
 * public/webapp whole — two renames, nothing copied.
 *
 * The server serves public/webapp all the time. On the live instance the old version keeps running while
 * `scripts/live-update.sh` builds the new one (npm ci → postinstall → this script). Built in place, Vite emptied the
 * folder and wrote it file by file: a phone opening the Mini App then could get a missing or a half-written file, and a
 * file of assets/ is kept for good (Cache-Control immutable, src/delivery/web/express/httpApp.ts). Now every file the
 * server reads is whole, from the old build or the new one. Between the two renames (a moment) there is no folder, and a
 * request then, or one whose file was found before the rename and opened after it, is a 404 with `no-store` — never part
 * of a file, never kept (httpApp.ts). A failed build leaves public/webapp as it was.
 *
 * Same file system on purpose: a rename into another one (a temporary folder in /tmp) is not a rename but a copy.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const WEB_APP_SOURCE = path.join(ROOT, 'webapp');
const WEB_APP_BUILD = path.join(ROOT, 'public', 'webapp');

/** Vite's build into `outDir`: the arguments go to `vite build`, the last command of webapp's `npm run build`. */
function viteBuildInto(outDir) {
  const result = spawnSync('npm', ['run', 'build', '--', '--outDir', outDir], {
    cwd: WEB_APP_SOURCE,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    throw new Error(`the web app build failed (${result.error?.message ?? `exit ${result.status ?? result.signal}`})`);
  }
}

/** Puts `next` in place of `target`; when the second rename fails, `target` gets its old build back. */
function replaceFolder(target, next) {
  const old = `${target}.old`;
  fs.rmSync(old, { recursive: true, force: true });
  const hadBuild = fs.existsSync(target);
  if (hadBuild) fs.renameSync(target, old);
  try {
    fs.renameSync(next, target);
  } catch (error) {
    if (hadBuild) fs.renameSync(old, target);
    throw error;
  }
  fs.rmSync(old, { recursive: true, force: true });
}

/**
 * Builds with `build(outDir)` into `<target>.next` and puts the result in place of `target` whole. `target` is not
 * touched until the build is complete; a build that fails or writes no index.html leaves it as it was.
 */
function buildInPlaceOf(target, build) {
  const next = `${target}.next`;
  fs.rmSync(next, { recursive: true, force: true });
  try {
    build(next);
    if (!fs.existsSync(path.join(next, 'index.html'))) {
      throw new Error(`the web app build wrote no index.html into ${next}: did --outDir reach vite build?`);
    }
    replaceFolder(target, next);
  } finally {
    fs.rmSync(next, { recursive: true, force: true });
  }
}

/** Text files the server sends compressed (#828), as `PRECOMPRESSED_EXTENSIONS` in src/delivery/web/express/precompressed.ts. */
const COMPRESSIBLE = new Set(['.js', '.mjs', '.css', '.html', '.svg', '.json', '.webmanifest', '.txt']);
/** Smaller files gain nothing worth a second request header. */
const MIN_BYTES = 1024;

/**
 * Writes `<file>.br` (Brotli, best quality) and `<file>.gz` (gzip 9) next to every text file of the build over 1 KB
 * (#828): the server sends them as they are, nothing is compressed per request. A copy that comes out no smaller is not
 * kept. Returns the sizes, for the build's report.
 */
function precompressFolder(folder) {
  const zlib = require('zlib');
  const totals = { files: 0, raw: 0, br: 0, gz: 0 };
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(file);
        continue;
      }
      if (!COMPRESSIBLE.has(path.extname(entry.name).toLowerCase())) continue;
      const raw = fs.readFileSync(file);
      if (raw.length < MIN_BYTES) continue;
      const br = zlib.brotliCompressSync(raw, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length },
      });
      const gz = zlib.gzipSync(raw, { level: 9 });
      totals.files += 1;
      totals.raw += raw.length;
      if (br.length < raw.length) {
        fs.writeFileSync(`${file}.br`, br);
        totals.br += br.length;
      }
      if (gz.length < raw.length) {
        fs.writeFileSync(`${file}.gz`, gz);
        totals.gz += gz.length;
      }
    }
  };
  walk(folder);
  return totals;
}

function viteBuildAndCompress(outDir) {
  viteBuildInto(outDir);
  const { files, raw, br, gz } = precompressFolder(outDir);
  const kb = bytes => `${Math.round(bytes / 1024)} KB`;
  console.log(`precompressed ${files} files: ${kb(raw)} → br ${kb(br)}, gzip ${kb(gz)}`);
}

if (require.main === module) {
  try {
    buildInPlaceOf(WEB_APP_BUILD, viteBuildAndCompress);
  } catch (error) {
    console.error(`✗ ${error.message}; ${path.relative(process.cwd(), WEB_APP_BUILD)} is as it was`);
    process.exit(1);
  }
}

module.exports = { buildInPlaceOf, precompressFolder };
