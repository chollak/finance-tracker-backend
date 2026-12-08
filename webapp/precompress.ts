import fs from 'fs'
import path from 'path'
import zlib from 'zlib'
import type { Plugin } from 'vite'

/** Text the server can send compressed (src/delivery/web/express/httpApp.ts, PRECOMPRESSED_TYPES); fonts and pictures are compressed already. */
const COMPRESSIBLE = /\.(js|mjs|css|svg|json|webmanifest|html)$/i
/** Smaller files gain nothing worth a second request header and a file on disk. */
const MIN_BYTES = 1024

/**
 * Writes `name.br` and `name.gz` next to each text file of `dir` that is at least 1 KB, when the copy is smaller (#828).
 * Brotli at its best level: the build runs once, the phone downloads every release. Returns the files compressed.
 */
export function precompressFolder(dir: string): string[] {
  const done: string[] = []
  const walk = (folder: string) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name)
      if (entry.isDirectory()) {
        walk(file)
        continue
      }
      if (!COMPRESSIBLE.test(entry.name)) continue
      const content = fs.readFileSync(file)
      if (content.length < MIN_BYTES) continue
      const br = zlib.brotliCompressSync(content, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
          [zlib.constants.BROTLI_PARAM_SIZE_HINT]: content.length,
        },
      })
      const gz = zlib.gzipSync(content, { level: zlib.constants.Z_BEST_COMPRESSION })
      if (br.length < content.length) fs.writeFileSync(`${file}.br`, br)
      if (gz.length < content.length) fs.writeFileSync(`${file}.gz`, gz)
      done.push(path.relative(dir, file))
    }
  }
  walk(dir)
  return done
}

/**
 * After the whole build — the service worker of vite-plugin-pwa included — compresses the output folder ahead, so the
 * server never compresses a file per request (#828).
 */
export function precompress(): Plugin {
  let outDir = ''
  return {
    name: 'kapelka-precompress',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
    },
    closeBundle: {
      sequential: true,
      order: 'post',
      handler() {
        precompressFolder(outDir)
      },
    },
  }
}
