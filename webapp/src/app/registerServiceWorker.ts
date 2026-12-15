import { reportClientError } from '@/shared/api';

/**
 * A registration that broke for a reason someone can fix: the server answered `sw.js` with an error code or the wrong
 * type, or the browser refused the worker. Anything else — "An unknown error occurred when fetching the script",
 * "Failed to fetch", a timeout — is the network of the phone or of Telegram's WebView for a moment (#980): the app
 * works without the worker, and the next start registers it.
 */
export function isFixableRegistrationError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'SecurityError') return true;
  return /bad HTTP response code|MIME type|SecurityError/i.test(error.message);
}

/** What a failed registration does: a fixable one is reported to the server, a network one only goes to the console. */
export function handleRegistrationError(error: unknown): void {
  if (isFixableRegistrationError(error)) {
    reportClientError(error, 'rejection');
    return;
  }
  console.warn('Service worker not registered this time', error);
}

/**
 * Registers the app's service worker (vite-plugin-pwa writes `/sw.js`; `injectRegister: false` in vite.config.ts).
 * Its own code instead of the plugin's `registerSW.js`, which had no `.catch`: a network blip at registration became an
 * unhandled rejection, a client error report and an alert to the admins (#980). After the page's `load`, as before.
 */
export function registerServiceWorker(nav: Navigator = navigator, win: Window = window): void {
  if (!('serviceWorker' in nav)) return;
  const register = () => {
    nav.serviceWorker.register('/sw.js', { scope: '/' }).catch(handleRegistrationError);
  };
  if (win.document.readyState === 'complete') register();
  else win.addEventListener('load', register, { once: true });
}
