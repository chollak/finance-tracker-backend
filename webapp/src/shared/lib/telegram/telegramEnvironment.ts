/**
 * Where the app runs: inside Telegram (a Mini App) or by a direct link in a browser. Telegram's SDK is loaded in a
 * plain browser too, with empty initData, so only initData tells them apart (design-system «Telegram»).
 */

function telegramWebApp() {
  return typeof window === 'undefined' ? undefined : window.Telegram?.WebApp;
}

/** The page runs inside Telegram: «Ещё» has no «Аккаунт», the theme follows Telegram (FT-125). */
export function insideTelegram(): boolean {
  return Boolean(telegramWebApp()?.initData);
}

/** Telegram's light or dark, only when the page really runs inside Telegram; null elsewhere. */
export function telegramColorScheme(): 'light' | 'dark' | null {
  const telegram = telegramWebApp();
  if (!telegram?.initData) return null;
  const scheme = telegram.colorScheme;
  return scheme === 'dark' || scheme === 'light' ? scheme : null;
}

/**
 * Closes the Mini App (#316: the way out of «Откройте Kapelka заново»). Telegram gives every client this command;
 * opening the Mini App again cannot be done from the page. Nothing happens outside Telegram.
 */
export function closeMiniApp(): void {
  telegramWebApp()?.close();
}

/**
 * Keeps the Mini App open when the user swipes down (Bot API 7.7): without it Telegram takes a downward swipe — a sheet
 * dragged to close, a list pulled at its top — as «minimise the app», and a record being typed goes with it. Telegram's
 * header still closes it. Older clients and a plain browser are left as they are.
 */
export function keepOpenOnSwipeDown(): void {
  const telegram = telegramWebApp();
  if (!telegram?.initData || !telegram.disableVerticalSwipes) return;
  if (!telegram.isVersionAtLeast?.('7.7')) return;
  try {
    telegram.disableVerticalSwipes();
  } catch {
    // a client that knows the method but refuses it keeps its own swipe
  }
}
