import fs from 'fs'
import os from 'os'
import path from 'path'
import zlib from 'zlib'
import { afterEach, describe, expect, it } from 'vitest'
import { precompressFolder } from './precompress'

describe('precompressFolder (#828)', () => {
  let dir = ''
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('writes .br and .gz of text files from 1 KB, nested folders too; leaves small files, fonts and pictures', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'precompress-'))
    const big = `export const words = "${'капелька '.repeat(400)}"`
    fs.mkdirSync(path.join(dir, 'assets'))
    fs.writeFileSync(path.join(dir, 'assets', 'index-AAAAAAAA.js'), big)
    fs.writeFileSync(path.join(dir, 'assets', 'index-BBBBBBBB.css'), `body{${'margin:0;'.repeat(300)}}`)
    fs.writeFileSync(path.join(dir, 'sw.js'), big)
    fs.writeFileSync(path.join(dir, 'tiny.js'), 'x=1')
    fs.writeFileSync(path.join(dir, 'assets', 'manrope-CCCCCCCC.woff2'), Buffer.alloc(4096, 1))

    const done = precompressFolder(dir).sort()

    expect(done).toEqual([path.join('assets', 'index-AAAAAAAA.js'), path.join('assets', 'index-BBBBBBBB.css'), 'sw.js'])
    const br = fs.readFileSync(path.join(dir, 'assets', 'index-AAAAAAAA.js.br'))
    const gz = fs.readFileSync(path.join(dir, 'assets', 'index-AAAAAAAA.js.gz'))
    expect(zlib.brotliDecompressSync(br).toString()).toBe(big)
    expect(zlib.gunzipSync(gz).toString()).toBe(big)
    expect(br.length).toBeLessThan(big.length / 4)
    expect(fs.existsSync(path.join(dir, 'tiny.js.br'))).toBe(false)
    expect(fs.existsSync(path.join(dir, 'assets', 'manrope-CCCCCCCC.woff2.br'))).toBe(false)
  })
})
