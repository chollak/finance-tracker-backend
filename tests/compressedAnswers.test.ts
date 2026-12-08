import 'reflect-metadata';
import express from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { createHttpApp } from '../src/delivery/web/express/httpApp';
import { listenOnLoopback, LoopbackServer } from './helpers/testServer';
const { precompressFolder } = require('../scripts/build-webapp.js');

/**
 * #828: the Mini App's files and the API's answers go compressed. The build keeps `.br` and `.gz` next to every text
 * file over 1 KB; the server sends the copy the browser takes, with the file's own type and cache, and `Vary`. JSON of
 * the API over 1 KB is compressed per request. Small answers, pictures and fonts go as they are.
 */

const BIG_JS = `export const chunk = ${JSON.stringify('kapelka '.repeat(2000))};\n`;
const BUILD: Record<string, string> = {
  'index.html': `<!doctype html><title>Kapelka</title>${'<!-- pad -->'.repeat(200)}`,
  'assets/index-BLbtmfHV.js': BIG_JS,
  'assets/index-BR9wcpse.css': `body{margin:0}${'.a{color:red}'.repeat(200)}`,
  'assets/tiny-Abcdef12.js': 'x=1',
  'assets/manrope-cyrillic-wght-normal-Dvxsihut.woff2': 'font'.repeat(1000),
  'sw.js': `self.addEventListener("install", () => {});${' '.repeat(2000)}`,
};

interface RawAnswer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function rawGet(baseUrl: string, requestPath: string, acceptEncoding?: string): Promise<RawAnswer> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { 'X-Dev-User-Id': '1' };
    if (acceptEncoding !== undefined) headers['Accept-Encoding'] = acceptEncoding;
    http.get(`${baseUrl}${requestPath}`, { headers }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

function decoded(answer: RawAnswer): string {
  switch (answer.headers['content-encoding']) {
    case 'br': return zlib.brotliDecompressSync(answer.body).toString();
    case 'gzip': return zlib.gunzipSync(answer.body).toString();
    default: return answer.body.toString();
  }
}

describe('compressed answers (#828)', () => {
  let webAppDir: string;
  let server: LoopbackServer;

  beforeAll(async () => {
    webAppDir = fs.mkdtempSync(path.join(os.tmpdir(), '828-webapp-'));
    for (const [name, content] of Object.entries(BUILD)) {
      fs.mkdirSync(path.dirname(path.join(webAppDir, name)), { recursive: true });
      fs.writeFileSync(path.join(webAppDir, name), content);
    }
    precompressFolder(webAppDir);
    const api = express.Router();
    api.get('/big', (_req, res) => {
      res.json({ success: true, data: Array.from({ length: 200 }, (_, i) => ({ id: i, name: 'Продукты' })) });
    });
    api.get('/small', (_req, res) => {
      res.json({ success: true });
    });
    server = await listenOnLoopback(createHttpApp(api, webAppDir));
  });

  afterAll(async () => {
    await server.close();
    fs.rmSync(webAppDir, { recursive: true, force: true });
  });

  it('the build keeps .br and .gz of text files over 1 KB only', () => {
    const names = (dir: string) => fs.readdirSync(path.join(webAppDir, dir));
    expect(names('assets')).toEqual(expect.arrayContaining(['index-BLbtmfHV.js.br', 'index-BLbtmfHV.js.gz', 'index-BR9wcpse.css.br']));
    expect(names('assets')).not.toContain('tiny-Abcdef12.js.br');
    expect(names('assets').filter(name => name.startsWith('manrope'))).toEqual(['manrope-cyrillic-wght-normal-Dvxsihut.woff2']);
    expect(names('.')).toEqual(expect.arrayContaining(['index.html.br', 'sw.js.gz']));
  });

  it.each([
    ['br', 'gzip, deflate, br'],
    ['gzip', 'gzip, deflate'],
  ])('a hashed chunk goes as its %s copy, with its own type and kept for good', async (encoding, accept) => {
    const answer = await rawGet(server.baseUrl, '/assets/index-BLbtmfHV.js', accept);

    expect(answer.status).toBe(200);
    expect(answer.headers['content-encoding']).toBe(encoding);
    expect(answer.headers['content-type']).toMatch(/^(application|text)\/javascript/);
    expect(answer.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(answer.headers.vary).toMatch(/Accept-Encoding/);
    expect(answer.body.length).toBeLessThan(BIG_JS.length / 5);
    expect(decoded(answer)).toBe(BIG_JS);
  });

  it('without Accept-Encoding the file goes as it is', async () => {
    const answer = await rawGet(server.baseUrl, '/assets/index-BLbtmfHV.js', '');

    expect(answer.headers['content-encoding']).toBeUndefined();
    expect(answer.body.toString()).toBe(BIG_JS);
    expect(answer.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('index.html and the service worker are compressed and still asked about every time', async () => {
    for (const requestPath of ['/', '/index.html', '/settings', '/sw.js']) {
      const answer = await rawGet(server.baseUrl, requestPath, 'br');

      expect(answer.headers['content-encoding']).toBe('br');
      expect(answer.headers['cache-control']).toBe('public, max-age=0');
      expect(decoded(answer)).toContain(requestPath === '/sw.js' ? 'install' : '<title>Kapelka</title>');
    }
  });

  it('a small file, a font and a path outside the build go as they are', async () => {
    expect((await rawGet(server.baseUrl, '/assets/tiny-Abcdef12.js', 'br')).headers['content-encoding']).toBeUndefined();
    const font = await rawGet(server.baseUrl, '/assets/manrope-cyrillic-wght-normal-Dvxsihut.woff2', 'br');
    expect(font.headers['content-encoding']).toBeUndefined();
    expect((await rawGet(server.baseUrl, '/assets/..%2f..%2fetc%2fpasswd.js', 'br')).status).toBe(404);
  });

  it('JSON of the API over 1 KB is compressed, a small answer is not', async () => {
    const big = await rawGet(server.baseUrl, '/api/big', 'gzip, br');
    expect(big.headers['content-encoding']).toBe('br');
    expect(JSON.parse(decoded(big)).data).toHaveLength(200);

    const small = await rawGet(server.baseUrl, '/api/small', 'gzip, br');
    expect(small.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(small.body.toString())).toEqual({ success: true });
  });
});
