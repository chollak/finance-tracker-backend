// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HAPTIC_TABLE, haptic, type HapticKind } from './haptic';

/** #835: the table of the Mini App is the iOS app's (ios/Kapelka/UI/Haptics.swift, FT-251) plus Telegram's controls. */

function fakeTelegram(version = '8.0') {
  const feedback = { impactOccurred: vi.fn(), notificationOccurred: vi.fn(), selectionChanged: vi.fn() };
  const webApp = {
    HapticFeedback: feedback,
    isVersionAtLeast: (wanted: string) => Number(version) >= Number(wanted),
  };
  (window as unknown as { Telegram?: unknown }).Telegram = { WebApp: webApp };
  return feedback;
}

afterEach(() => {
  delete (window as unknown as { Telegram?: unknown }).Telegram;
});

describe('haptic (#835)', () => {
  it.each<[HapticKind, string, unknown]>([
    ['saved', 'notificationOccurred', 'success'],
    ['attention', 'notificationOccurred', 'warning'],
    ['failed', 'notificationOccurred', 'error'],
    ['deleted', 'notificationOccurred', 'warning'],
    ['selection', 'selectionChanged', undefined],
    ['press', 'impactOccurred', 'light'],
  ])('%s plays %s(%s)', (kind, method, argument) => {
    const feedback = fakeTelegram();

    haptic(kind);

    const called = feedback[method as keyof typeof feedback];
    expect(called).toHaveBeenCalledTimes(1);
    if (argument !== undefined) expect(called).toHaveBeenCalledWith(argument);
    const others = Object.entries(feedback).filter(([name]) => name !== method);
    for (const [, other] of others) expect(other).not.toHaveBeenCalled();
  });

  it('the table names every kind', () => {
    expect(Object.keys(HAPTIC_TABLE).sort()).toEqual(['attention', 'deleted', 'failed', 'press', 'saved', 'selection']);
  });

  it('is silent in a browser, without Telegram', () => {
    expect(() => haptic('saved')).not.toThrow();
  });

  it('is silent in a Telegram older than 6.1, where the call only warns in the console', () => {
    const feedback = fakeTelegram('6.0');

    haptic('selection');

    expect(feedback.selectionChanged).not.toHaveBeenCalled();
  });

  it('never throws when Telegram does', () => {
    const feedback = fakeTelegram();
    feedback.notificationOccurred.mockImplementation(() => {
      throw new Error('WebAppHapticFeedbackNotSupported');
    });

    expect(() => haptic('saved')).not.toThrow();
  });
});
