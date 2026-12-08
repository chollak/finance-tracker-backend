import { describe, expect, it } from 'vitest'
import { fontPreloadTags } from './fontPreload'

describe('fontPreloadTags', () => {
  it('preloads the cyrillic and latin Manrope of the build, crossorigin, and nothing else', () => {
    const tags = fontPreloadTags([
      'assets/index-DP2DInV_.js',
      'assets/manrope-latin-wght-normal-DHIcAJRg.woff2',
      'assets/manrope-cyrillic-wght-normal-Dvxsihut.woff2',
      'assets/manrope-cyrillic-ext-wght-normal-Aaaaaaaa.woff2',
      'assets/logo-Bbbbbbbb.svg',
    ])

    expect(tags.map((tag) => tag.attrs?.href)).toEqual([
      '/assets/manrope-cyrillic-wght-normal-Dvxsihut.woff2',
      '/assets/manrope-latin-wght-normal-DHIcAJRg.woff2',
    ])
    for (const tag of tags) {
      expect(tag).toMatchObject({ tag: 'link', injectTo: 'head' })
      expect(tag.attrs).toMatchObject({ rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: '' })
    }
  })
})
