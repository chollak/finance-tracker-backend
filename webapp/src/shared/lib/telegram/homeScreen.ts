/**
 * Telegram's home screen icon and «Настройки» in the Mini App's menu (#836, Bot API 8.0 and 7.0). Outside Telegram, in
 * an older client or on a platform without icons, everything here says «unsupported» or does nothing.
 */

export type HomeScreenStatus = 'unsupported' | 'unknown' | 'added' | 'missed';

/** How long the client may take to answer before the icon counts as unsupported. */
const CHECK_WAIT_MS = 1_500;

function telegramWebApp() {
  const webApp = typeof window === 'undefined' ? undefined : window.Telegram?.WebApp;
  return webApp?.initData ? webApp : undefined;
}

/** Whether the icon can be offered: `missed` (not there) or `unknown` (can be added, cannot tell). */
export function canOfferHomeScreen(status: HomeScreenStatus): boolean {
  return status === 'missed' || status === 'unknown';
}

export function checkHomeScreen(): Promise<HomeScreenStatus> {
  const webApp = telegramWebApp();
  if (!webApp?.checkHomeScreenStatus || !webApp.addToHomeScreen || !webApp.isVersionAtLeast?.('8.0')) {
    return Promise.resolve('unsupported');
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('unsupported'), CHECK_WAIT_MS);
    try {
      webApp.checkHomeScreenStatus?.((status) => {
        clearTimeout(timer);
        resolve(status);
      });
    } catch {
      clearTimeout(timer);
      resolve('unsupported');
    }
  });
}

/** Telegram's own prompt «Добавить на экран Домой». */
export function addToHomeScreen(): void {
  try {
    telegramWebApp()?.addToHomeScreen?.();
  } catch {
    // a client that knows the method but refuses it: nothing was added
  }
}

/** Calls `listener` when the icon was added; returns the unsubscribe. */
export function onHomeScreenAdded(listener: () => void): () => void {
  const webApp = telegramWebApp();
  if (!webApp?.onEvent) return () => {};
  webApp.onEvent('homeScreenAdded', listener);
  return () => webApp.offEvent?.('homeScreenAdded', listener);
}

/** Shows «Настройки» in the Mini App's menu; a press calls `open`. Returns what hides it again. */
export function showSettingsButton(open: () => void): () => void {
  const webApp = telegramWebApp();
  const button = webApp?.SettingsButton;
  if (!button || !webApp?.isVersionAtLeast?.('7.0')) return () => {};
  try {
    button.onClick(open);
    button.show();
  } catch {
    return () => {};
  }
  return () => {
    try {
      button.offClick(open);
      button.hide();
    } catch {
      // gone with the client
    }
  };
}
