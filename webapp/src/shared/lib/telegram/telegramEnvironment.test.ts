import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeMiniApp, insideTelegram, keepOpenOnSwipeDown, telegramColorScheme } from './telegramEnvironment';

/**
 * Inside Telegram or by a direct link (FT-125, board «„Ещё“ в браузере»): the Telegram SDK is loaded in a plain
 * browser too, with empty initData, so only initData tells the two apart.
 */
describe('where the app runs', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('inside Telegram: initData is there, and Telegram says light or dark', () => {
    vi.stubGlobal('window', { Telegram: { WebApp: { initData: 'query_id=1&hash=abc', colorScheme: 'dark' } } });

    expect(insideTelegram()).toBe(true);
    expect(telegramColorScheme()).toBe('dark');
  });

  it('a plain browser with the SDK loaded is not Telegram, and its colorScheme does not count', () => {
    vi.stubGlobal('window', { Telegram: { WebApp: { initData: '', colorScheme: 'light' } } });

    expect(insideTelegram()).toBe(false);
    expect(telegramColorScheme()).toBeNull();
  });

  it('without the SDK, or without a window at all (static render), it is a browser', () => {
    vi.stubGlobal('window', {});
    expect(insideTelegram()).toBe(false);

    vi.stubGlobal('window', undefined);
    expect(insideTelegram()).toBe(false);
    expect(telegramColorScheme()).toBeNull();
  });
});

/** #316: the reopen screen's way out — Telegram gives every client the command to close the Mini App. */
describe('closing the Mini App', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks Telegram to close it', () => {
    const close = vi.fn();
    vi.stubGlobal('window', { Telegram: { WebApp: { initData: 'query_id=1&hash=abc', close } } });

    closeMiniApp();

    expect(close).toHaveBeenCalledTimes(1);
  });

  it('does nothing without Telegram', () => {
    vi.stubGlobal('window', {});
    expect(() => closeMiniApp()).not.toThrow();

    vi.stubGlobal('window', undefined);
    expect(() => closeMiniApp()).not.toThrow();
  });
});

/** A downward swipe must not minimise the Mini App: a sheet dragged to close took the whole app with it. */
describe('keeping the Mini App open on a swipe down', () => {
  afterEach(() => vi.unstubAllGlobals());

  const webApp = (version: string, initData = 'query_id=1&hash=abc') => ({
    initData,
    disableVerticalSwipes: vi.fn(),
    isVersionAtLeast: (wanted: string) => Number(version) >= Number(wanted),
  });

  it('turns Telegram’s vertical swipes off from Bot API 7.7', () => {
    const telegram = webApp('8.0');
    vi.stubGlobal('window', { Telegram: { WebApp: telegram } });

    keepOpenOnSwipeDown();
    expect(telegram.disableVerticalSwipes).toHaveBeenCalledTimes(1);
  });

  it('leaves older clients and a plain browser alone', () => {
    const old = webApp('7.6');
    vi.stubGlobal('window', { Telegram: { WebApp: old } });
    keepOpenOnSwipeDown();
    expect(old.disableVerticalSwipes).not.toHaveBeenCalled();

    const browser = webApp('8.0', '');
    vi.stubGlobal('window', { Telegram: { WebApp: browser } });
    keepOpenOnSwipeDown();
    expect(browser.disableVerticalSwipes).not.toHaveBeenCalled();
  });

  it('a client that refuses the call does not break the start', () => {
    const telegram = { ...webApp('8.0'), disableVerticalSwipes: vi.fn(() => { throw new Error('unsupported'); }) };
    vi.stubGlobal('window', { Telegram: { WebApp: telegram } });

    expect(() => keepOpenOnSwipeDown()).not.toThrow();
  });
});
