// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addToHomeScreen, canOfferHomeScreen, checkHomeScreen, onHomeScreenAdded, showSettingsButton } from './homeScreen';

/** #836: the home screen icon and «Настройки» of Telegram, silent where Telegram cannot. */

function telegram(version: string, extra: Record<string, unknown> = {}) {
  const webApp = {
    initData: 'query_id=1',
    isVersionAtLeast: (wanted: string) => Number(version) >= Number(wanted),
    onEvent: vi.fn(),
    offEvent: vi.fn(),
    ...extra,
  };
  (window as unknown as { Telegram?: unknown }).Telegram = { WebApp: webApp };
  return webApp;
}

afterEach(() => {
  delete (window as unknown as { Telegram?: unknown }).Telegram;
  vi.useRealTimers();
});

describe('checkHomeScreen', () => {
  it('is unsupported in a browser, in a plain page with the SDK, and below Bot API 8.0', async () => {
    expect(await checkHomeScreen()).toBe('unsupported');
    telegram('7.10', { checkHomeScreenStatus: (done: (s: string) => void) => done('missed'), addToHomeScreen: vi.fn() });
    expect(await checkHomeScreen()).toBe('unsupported');
    telegram('8.0', { initData: '', checkHomeScreenStatus: (done: (s: string) => void) => done('missed'), addToHomeScreen: vi.fn() });
    expect(await checkHomeScreen()).toBe('unsupported');
  });

  it('answers what Telegram says', async () => {
    telegram('8.0', { checkHomeScreenStatus: (done: (s: string) => void) => done('missed'), addToHomeScreen: vi.fn() });
    expect(await checkHomeScreen()).toBe('missed');
  });

  it('counts a client that never answers as unsupported', async () => {
    vi.useFakeTimers();
    telegram('8.0', { checkHomeScreenStatus: () => {}, addToHomeScreen: vi.fn() });
    const status = checkHomeScreen();
    vi.advanceTimersByTime(2_000);
    expect(await status).toBe('unsupported');
  });

  it('offers only a missing or unknown icon', () => {
    expect(['missed', 'unknown', 'added', 'unsupported'].filter((s) => canOfferHomeScreen(s as never))).toEqual(['missed', 'unknown']);
  });
});

describe('addToHomeScreen and its event', () => {
  it('asks Telegram, and listens for homeScreenAdded until stopped', () => {
    const add = vi.fn();
    const webApp = telegram('8.0', { addToHomeScreen: add });
    addToHomeScreen();
    expect(add).toHaveBeenCalledTimes(1);

    const listener = vi.fn();
    const stop = onHomeScreenAdded(listener);
    expect(webApp.onEvent).toHaveBeenCalledWith('homeScreenAdded', listener);
    stop();
    expect(webApp.offEvent).toHaveBeenCalledWith('homeScreenAdded', listener);
  });
});

describe('showSettingsButton', () => {
  it('shows «Настройки» from 7.0 and hides it again', () => {
    const button = { isVisible: false, show: vi.fn(), hide: vi.fn(), onClick: vi.fn(), offClick: vi.fn() };
    telegram('7.0', { SettingsButton: button });
    const open = vi.fn();

    const hide = showSettingsButton(open);
    expect(button.onClick).toHaveBeenCalledWith(open);
    expect(button.show).toHaveBeenCalled();
    hide();
    expect(button.offClick).toHaveBeenCalledWith(open);
    expect(button.hide).toHaveBeenCalled();
  });

  it('does nothing in an older client', () => {
    const button = { isVisible: false, show: vi.fn(), hide: vi.fn(), onClick: vi.fn(), offClick: vi.fn() };
    telegram('6.9', { SettingsButton: button });
    showSettingsButton(vi.fn())();
    expect(button.show).not.toHaveBeenCalled();
  });
});
