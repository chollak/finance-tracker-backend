import { describe, expect, it } from 'vitest';
import { pastelColors } from '@/shared/config/pastelTokens';

/**
 * #838: the text colours of «Пастель» on the backgrounds they are used on reach WCAG AA (4.5:1 for text), in the light
 * and the dark theme. jsdom draws nothing, so axe's colour check cannot run in the screens' test; the tokens are the
 * one source of every colour (docs/pastel/tokens.json → the generated pastelTokens.ts), so their pairs are checked here.
 *
 * `ink-muted` is not text on `track` / `sheet-track` (4.28 and 4.15): text on a track is `seg-off`, made for it
 * (the conversion pill of manual entry was muted, fixed with this test); a disabled control's muted label is exempt.
 */

type TokenName = keyof (typeof pastelColors)['light'];

function colour(name: string, theme: 'light' | 'dark'): string {
  const value = pastelColors[theme][name as TokenName];
  if (!value) throw new Error(`No token ${name}`);
  return value;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
  const linear = (channel: number) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(text: string, background: string): number {
  const [light, dark] = [luminance(text), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

const PASTELS = ['pastel-mint', 'pastel-peach', 'pastel-sky', 'pastel-lilac', 'pastel-butter', 'pastel-rose', 'pastel-sand', 'pastel-mist'];

/** Text token → the backgrounds it is written on. */
const PAIRS: [string, string[]][] = [
  ['ink', ['bg', 'card', 'track', 'seg-on', 'sheet', 'sheet-card', 'sheet-track']],
  ['ink-muted', ['bg', 'card', 'sheet', 'sheet-card']],
  ['seg-off', ['track', 'sheet-track']],
  ['on-primary', ['primary']],
  ['on-primary-muted', ['primary']],
  ['income', ['bg', 'card', 'sheet-card']],
  ['pastel-ink', PASTELS],
  ['mint-ink', ['pastel-mint']],
  ['peach-ink', ['pastel-peach']],
];

describe('text colours of «Пастель» reach WCAG AA (#838)', () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const [text, backgrounds] of PAIRS) {
      for (const background of backgrounds) {
        it(`${theme}: ${text} on ${background}`, () => {
          const textName = text === 'ink-muted' ? 'muted' : text;
          expect(contrast(colour(textName, theme), colour(background, theme))).toBeGreaterThanOrEqual(4.5);
        });
      }
    }
  }
});
