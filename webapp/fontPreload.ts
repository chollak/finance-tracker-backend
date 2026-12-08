import type { HtmlTagDescriptor, Plugin } from 'vite'

/** The two Manrope files every screen needs on its first paint: Russian text (cyrillic), digits and «USD» (latin). */
export const FIRST_PAINT_FONTS = /(^|\/)manrope-(cyrillic|latin)-wght-normal-[\w-]+\.woff2$/

/**
 * `<link rel="preload" as="font">` for Manrope in the built index.html. Without it the browser finds the fonts only
 * after it has read the CSS — a second round trip, Uzbekistan to Germany, before the text gets its face (Lighthouse:
 * the longest chain of the start). The names carry Vite's hash, so they are read from the bundle.
 */
export function fontPreloadTags(fileNames: readonly string[], base = '/'): HtmlTagDescriptor[] {
  return fileNames
    .filter((name) => FIRST_PAINT_FONTS.test(name))
    .sort()
    .map((name) => ({
      tag: 'link',
      attrs: { rel: 'preload', as: 'font', type: 'font/woff2', href: `${base}${name}`, crossorigin: '' },
      injectTo: 'head',
    }))
}

export function preloadFonts(): Plugin {
  let base = '/'
  return {
    name: 'kapelka-preload-fonts',
    apply: 'build',
    configResolved(config) {
      base = config.base
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, context) {
        return fontPreloadTags(Object.keys(context.bundle ?? {}), base)
      },
    },
  }
}
