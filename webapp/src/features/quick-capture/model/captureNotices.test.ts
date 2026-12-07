import { afterEach, describe, expect, it, vi } from 'vitest';
import * as notices from './captureNotices';
import {
  LOST_DETAILS_FOOTNOTE,
  notWrittenLines,
  notWrittenNotice,
  sendFailedNotice,
  transfersNotice,
  withoutAmountLine,
  withoutAmountNotice,
} from './captureNotices';
import { TOAST_TITLE_BUDGET } from '@/shared/lib/text';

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
 * (`ios/Kapelka/UI/LastPhrase.swift`), «напишите» for its «скажите»: the Mini App has no voice. «с суммой» is held
 * together by a non-breaking space, so the preposition never ends a line (#558).
 */
describe('what was named without an amount', () => {
  it('is one line on the review screen', () => {
    expect(withoutAmountLine(['такси'])).toBe('Без суммы, не записал: такси — напишите с\u00a0суммой');
    expect(withoutAmountLine(['такси', 'обед'])).toBe('Без суммы, не записал: такси, обед — напишите с\u00a0суммой');
  });

  it('is the toast when nothing else was in the phrase', () => {
    expect(withoutAmountNotice(['такси'])).toEqual({ title: 'Без суммы, не записал: такси', detail: 'Напишите с\u00a0суммой' });
  });

  it('names the ones that fit the two lines of the title, then how many more (#571)', () => {
    const notice = withoutAmountNotice(['такси', 'обед', 'кофе', 'продукты', 'аптека', 'бензин']);
    expect(notice?.title).toBe('Без суммы, не записал: такси, обед, кофе и\u00a0ещё\u00a03');
    expect(notice?.title.length).toBeLessThanOrEqual(TOAST_TITLE_BUDGET);
  });

  it('names only what has a name, and nothing when there is none', () => {
    expect(withoutAmountLine(['такси', '  '])).toBe('Без суммы, не записал: такси — напишите с\u00a0суммой');
    expect(withoutAmountLine([])).toBeNull();
    expect(withoutAmountNotice([' '])).toBeNull();
  });
});

/**
 * #558: what the server refused to write (`notWritten`, #299) — «кофе 25к, машина 1.2 млрд» writes the coffee, the car
 * is over the limit. A line per record with its reason, in the words of the server's ack.
 */
describe('what the server did not write', () => {
  const BILLION = '1\u00a0000\u00a0000\u00a0000';

  it('is a line per record with its reason', () => {
    expect(
      notWrittenLines([
        { description: 'машина', reason: 'amount_too_large' },
        { description: 'долг', reason: 'amount_invalid' },
        { description: 'наушники', reason: 'no_account', currency: 'USD' },
        { description: 'чай', reason: 'no_account', currency: 'UZS' },
        { description: 'дом', reason: 'refused' },
      ])
    ).toEqual([
      `Не записал: машина — сумма больше ${BILLION}`,
      'Не записал: долг — сумма должна быть числом больше нуля',
      'Не записал: наушники — нет счёта в\u00a0долларах',
      'Не записал: чай — нет счёта в\u00a0сумах',
      'Не записал: дом — запись не прошла проверку',
    ]);
  });

  it('sends money moved between own accounts to the transfer screen', () => {
    expect(notWrittenLines([{ description: 'перевод', reason: 'own_transfer', fromAccount: 'Карта', toAccount: 'Наличные' }])).toEqual([
      'Не записал: перевод — это перевод между счетами — «Счета» → «Перевести»',
    ]);
  });

  it('says a reason this build does not know as a refusal, and leaves out what has no name', () => {
    expect(notWrittenLines([{ description: 'машина', reason: 'something_new' }, { description: ' ', reason: 'refused' }])).toEqual([
      'Не записал: машина — запись не прошла проверку',
    ]);
  });

  it('is the toast when nothing was written: the names, and the reason', () => {
    expect(notWrittenNotice([{ description: 'машина', reason: 'amount_too_large' }], [])).toEqual({
      title: 'Не записал: машина',
      detail: `Сумма больше ${BILLION}`,
    });
    expect(
      notWrittenNotice([{ description: 'машина', reason: 'amount_too_large' }, { description: 'дом', reason: 'amount_too_large' }], [])
    ).toEqual({ title: 'Не записал: машина, дом', detail: `Сумма больше ${BILLION}` });
  });

  it('names all when the reasons differ, the reason of the first only: the second line of a toast is one, cut short', () => {
    expect(notWrittenNotice([{ description: 'машина', reason: 'amount_too_large' }], ['такси'])).toEqual({
      title: 'Не записал: машина, такси',
      detail: `Машина — сумма больше ${BILLION}; ещё\u00a01`,
    });
    expect(
      notWrittenNotice(
        [
          { description: 'машина', reason: 'amount_too_large' },
          { description: 'наушники', reason: 'no_account', currency: 'USD' },
        ],
        ['такси']
      )
    ).toEqual({ title: 'Не записал: машина, наушники, такси', detail: `Машина — сумма больше ${BILLION}; ещё\u00a02` });
  });

  it('keeps the title to two lines: the names that fit, then how many more — none is lost silently (#571)', () => {
    const refused = ['машина', 'наушники', 'холодильник', 'стиральная машина', 'велосипед'].map((description) => ({
      description,
      reason: 'amount_too_large',
    }));
    const notice = notWrittenNotice(refused, []);
    expect(notice?.title).toBe('Не записал: машина, наушники, холодильник и\u00a0ещё\u00a02');
    expect(notice?.title.length).toBeLessThanOrEqual(TOAST_TITLE_BUDGET);
  });

  it('names one at least, cut in the text when long, and counts the rest (#574)', () => {
    const long = 'очень длинное название покупки в магазине у дома на углу';
    const refused = [long, 'дом'].map((description) => ({ description, reason: 'amount_too_large' }));
    expect(notWrittenNotice(refused, [])?.title).toBe('Не записал: очень длинное название покупки… и\u00a0ещё\u00a01');
  });

  it('is no toast when the server refused nothing', () => {
    expect(notWrittenNotice([], ['такси'])).toBeNull();
  });

  it('after a lost answer says the details are not known', () => {
    expect(LOST_DETAILS_FOOTNOTE).toBe('Первый ответ потерялся — не знаю, всё ли из фразы записано');
  });
});

/** #770: the person's AI readings for today are spent — said so, and that manual entry works. */
describe('the AI readings of the day are spent', () => {
  it('says the readings are over for today and offers manual entry', () => {
    expect(sendFailedNotice({ statusCode: 429, code: 'AI_DAILY_LIMIT' })).toEqual({
      title: 'Разборы на сегодня закончились',
      detail: 'Текст остался в поле — завтра снова, а сейчас можно ввести вручную',
    });
  });

  it('a 429 of the per-address limit stays «Слишком много запросов»', () => {
    expect(sendFailedNotice({ statusCode: 429 }).title).toBe('Слишком много запросов');
  });
});

/** Mini App audit 2026-12: the AI did not answer — the toast says the text was not read and that manual entry works. */
describe('the AI that reads the phrase did not answer', () => {
  it('says the text was not read and offers manual entry', () => {
    expect(sendFailedNotice({ statusCode: 502, code: 'EXTERNAL_SERVICE_ERROR' })).toEqual({
      title: 'Не получилось разобрать текст',
      detail: 'Текст остался в поле — попробуйте ещё раз или введите вручную',
    });
  });

  it('a gateway’s 502 without the server stays the general failure', () => {
    expect(sendFailedNotice({ statusCode: 502 }).title).toBe('Не удалось записать');
  });
});


describe('the notice of a transfer the phrase made (#763)', () => {
  const transfer = { id: 'm1', fromAccount: 'Карта', toAccount: 'Наличные', amountMinor: 20_000_000, currency: 'UZS' as const, date: '2026-12-07' };

  it('names the accounts and the amount, as the transfer form does', () => {
    expect(transfersNotice([transfer])).toEqual({ title: 'Перевод записан', detail: 'Карта → Наличные · 200\u00a0000\u00a0сум' });
  });

  it('a few: how many, and the first', () => {
    expect(transfersNotice([transfer, { ...transfer, id: 'm2' }])?.title).toBe('Переводов записано: 2');
  });

  it('none: no notice', () => {
    expect(transfersNotice([])).toBeNull();
  });
});
