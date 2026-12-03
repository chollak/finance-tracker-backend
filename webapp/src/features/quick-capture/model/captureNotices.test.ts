import { afterEach, describe, expect, it, vi } from 'vitest';
import * as notices from './captureNotices';
import { sendFailedNotice, withoutAmountLine, withoutAmountNotice } from './captureNotices';

/**
 * A phrase the server refused with 401. In a browser the session is over and the login screen opens (FT-128): «Вход —
 * через Telegram». Inside Telegram there is nowhere to sign in — the Mini App's initData is refused (#316), and only
 * opening the Mini App again helps; the app shows «Откройте Kapelka заново» at the same time.
 */
describe('the notice of a phrase refused with 401', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('in a browser: sign in again, through Telegram', () => {
    vi.stubGlobal('window', { Telegram: { WebApp: { initData: '' } } });

    expect(sendFailedNotice({ statusCode: 401 })).toEqual({ title: 'Нужно войти снова', detail: 'Вход — через Telegram, текст останется в поле' });
  });

  it('inside Telegram: open Kapelka again — never «Вход — через Telegram»', () => {
    vi.stubGlobal('window', { Telegram: { WebApp: { initData: 'query_id=1&hash=abc' } } });

    const notice = sendFailedNotice({ statusCode: 401, code: 'INIT_DATA_EXPIRED' });

    expect(notice).toEqual({ title: 'Откройте Kapelka заново', detail: 'Закройте её и откройте снова из чата с ботом' });
    expect(`${notice.title} ${notice.detail}`).not.toMatch(/Вход|войти/);
  });
});

/** #314: voice is in the bot and the iOS app, never in the Mini App — no notice promises it «скоро». */
describe('the notices about voice', () => {
  it('there are none', () => {
    const texts = Object.values(notices)
      .filter((value): value is notices.CaptureNotice => typeof value === 'object' && value !== null && 'title' in value)
      .map((notice) => `${notice.title} ${notice.detail}`);

    expect(texts.length).toBeGreaterThan(0);
    expect(texts.filter((text) => /[Гг]олос/.test(text))).toEqual([]);
  });
});

/**
 * #304: what the phrase names without an amount is not written. The words are the iOS app's
 * (`ios/Kapelka/UI/LastPhrase.swift`), «напишите» for its «скажите»: the Mini App has no voice.
 */
describe('what was named without an amount', () => {
  it('is one line on the review screen', () => {
    expect(withoutAmountLine(['такси'])).toBe('Без суммы, не записал: такси — напишите с суммой');
    expect(withoutAmountLine(['такси', 'обед'])).toBe('Без суммы, не записал: такси, обед — напишите с суммой');
  });

  it('is the toast when nothing else was in the phrase', () => {
    expect(withoutAmountNotice(['такси'])).toEqual({ title: 'Без суммы, не записал: такси', detail: 'Напишите с суммой' });
  });

  it('names only what has a name, and nothing when there is none', () => {
    expect(withoutAmountLine(['такси', '  '])).toBe('Без суммы, не записал: такси — напишите с суммой');
    expect(withoutAmountLine([])).toBeNull();
    expect(withoutAmountNotice([' '])).toBeNull();
  });
});
