import fs from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { RequestHandler } from 'express';
import { createHttpApp } from '../src/delivery/web/express/httpApp';

/**
 * #828: the Mini App opens from Uzbekistan on a server in Germany. The build puts `.br` and `.gz` next to its text
 * files (webapp/precompress.ts); the server sends the copy the browser takes, with the original's type and cache
 * headers. JSON of the API over 1 KB is compressed on the fly; a small answer goes as it is.
 */

const FOREVER = 'public, max-age=31536000, immutable';
const ASK_EVERY_TIME = 'public, max-age=0';
const SCRIPT = `export const words = "${'капелька '.repeat(500)}"`;
const BIG = { items: Array.from({ length: 200 }, (_, i) => ({ id: i, name: `запись ${i}` })) };

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

describe('compressed files and answers (#828)', () => {
  let dir: string;
  let server: http.Server;
  let port: number;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), '828-webapp-'));
    fs.mkdirSync(path.join(dir, 'assets'));
    const write = (name: string, content: string | Buffer) => fs.writeFileSync(path.join(dir, name), content);
    write('index.html', '<!doctype html><title>Kapelka</title>');
    write('assets/index-BLbtmfHV.js', SCRIPT);
    write('assets/index-BLbtmfHV.js.br', zlib.brotliCompressSync(SCRIPT));
    write('assets/index-BLbtmfHV.js.gz', zlib.gzipSync(SCRIPT));
    write('assets/only-gzip-Ab12Cd34.css', 'body{margin:0}');
    write('assets/only-gzip-Ab12Cd34.css.gz', zlib.gzipSync('body{margin:0}'));
    write('assets/plain-Zz98Yy76.js', 'export {}');
    write('sw.js', SCRIPT);
    write('sw.js.br', zlib.brotliCompressSync(SCRIPT));

    const api: RequestHandler = (req, res) => {
      if (req.path === '/big') res.json(BIG);
      else res.json({ ok: true });
    };
    server = http.createServer(createHttpApp(api, dir));
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function get(requestPath: string, acceptEncoding?: string, method = 'GET'): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const headers: http.OutgoingHttpHeaders = acceptEncoding === undefined ? {} : { 'Accept-Encoding': acceptEncoding };
      const req = http.request({ hostname: '127.0.0.1', port, path: requestPath, method, headers }, res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      });
      req.on('error', reject);
      req.end();
    });
  }

  it('a hashed script goes as brotli to a browser that takes it, kept for good, typed as JavaScript', async () => {
    const res = await get('/assets/index-BLbtmfHV.js', 'gzip, deflate, br');

    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBe('br');
    expect(res.headers['content-type']).toMatch(/^(text|application)\/javascript/);
    expect(res.headers['cache-control']).toBe(FOREVER);
    expect(res.headers.vary).toMatch(/Accept-Encoding/i);
    expect(zlib.brotliDecompressSync(res.body).toString()).toBe(SCRIPT);
    expect(res.body.length).toBeLessThan(SCRIPT.length / 4);
  });

  it('gzip when the browser takes no brotli', async () => {
    const res = await get('/assets/index-BLbtmfHV.js', 'gzip');

    expect(res.headers['content-encoding']).toBe('gzip');
    expect(res.headers['cache-control']).toBe(FOREVER);
    expect(zlib.gunzipSync(res.body).toString()).toBe(SCRIPT);
  });

  it('the original when the browser takes neither, still saying it varies', async () => {
    const res = await get('/assets/index-BLbtmfHV.js', 'identity');

    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString()).toBe(SCRIPT);
    expect(res.headers['cache-control']).toBe(FOREVER);
    expect(res.headers.vary).toMatch(/Accept-Encoding/i);
  });

  it('gzip of a file that has only a .gz; the original of a file that has no copy', async () => {
    const css = await get('/assets/only-gzip-Ab12Cd34.css', 'br, gzip');
    expect(css.headers['content-encoding']).toBe('gzip');
    expect(css.headers['content-type']).toMatch(/^text\/css/);
    expect(zlib.gunzipSync(css.body).toString()).toBe('body{margin:0}');

    const plain = await get('/assets/plain-Zz98Yy76.js', 'br, gzip');
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.body.toString()).toBe('export {}');
    expect(plain.headers['cache-control']).toBe(FOREVER);
  });

  it('the service worker goes compressed but is still asked about every time', async () => {
    const res = await get('/sw.js', 'br');

    expect(res.headers['content-encoding']).toBe('br');
    expect(res.headers['cache-control']).toBe(ASK_EVERY_TIME);
  });

  it('a HEAD says the same headers', async () => {
    const res = await get('/assets/index-BLbtmfHV.js', 'br', 'HEAD');

    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBe('br');
    expect(res.headers['cache-control']).toBe(FOREVER);
  });

  it('a chunk not in the build is still 404 no-store, even with a compressed name asked', async () => {
    const res = await get('/assets/page-home-Gone1234.js', 'br');

    expect(res.status).toBe(404);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('a path out of the folder is not served from a copy', async () => {
    const res = await get('/assets/..%2f..%2fetc%2fpasswd.js', 'br');

    expect(res.headers['content-encoding']).toBeUndefined();
  });

  it('JSON of the API over 1 KB goes compressed; a small one as it is', async () => {
    const big = await get('/api/big', 'gzip, br');
    expect(big.headers['content-encoding']).toMatch(/^(br|gzip)$/);
    const text = (big.headers['content-encoding'] === 'br' ? zlib.brotliDecompressSync(big.body) : zlib.gunzipSync(big.body)).toString();
    expect(JSON.parse(text)).toEqual(BIG);

    const small = await get('/api/small', 'gzip, br');
    expect(small.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(small.body.toString())).toEqual({ ok: true });
  });
});
