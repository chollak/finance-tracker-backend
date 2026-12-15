import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const reportClientError = vi.fn();
vi.mock('@/shared/api', () => ({ reportClientError: (...args: unknown[]) => reportClientError(...args) }));

import { handleRegistrationError, isFixableRegistrationError, registerServiceWorker } from './registerServiceWorker';

const networkBlip = new TypeError(
  "Failed to register a ServiceWorker for scope ('/') with script ('/sw.js'): An unknown error occurred when fetching the script."
);
const notFound = new TypeError(
  "Failed to register a ServiceWorker for scope ('/') with script ('/sw.js'): A bad HTTP response code (404) was received when fetching the script."
);
const wrongType = new DOMException(
  "Failed to register a ServiceWorker for scope ('/') with script ('/sw.js'): The script has an unsupported MIME type ('text/html').",
  'SecurityError'
);

describe('service worker registration (#980)', () => {
  beforeEach(() => {
    reportClientError.mockClear();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('tells a network blip from a registration someone can fix', () => {
    expect(isFixableRegistrationError(networkBlip)).toBe(false);
    expect(isFixableRegistrationError(new TypeError('Failed to fetch'))).toBe(false);
    expect(isFixableRegistrationError('nothing')).toBe(false);
    expect(isFixableRegistrationError(notFound)).toBe(true);
    expect(isFixableRegistrationError(wrongType)).toBe(true);
  });

  it('does not report a network blip, only writes it to the console', () => {
    handleRegistrationError(networkBlip);
    expect(reportClientError).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalled();
  });

  it('reports a registration the server broke', () => {
    handleRegistrationError(notFound);
    expect(reportClientError).toHaveBeenCalledWith(notFound, 'rejection');
  });

  it('catches the rejected registration: no unhandled rejection', async () => {
    const register = vi.fn().mockRejectedValue(networkBlip);
    const nav = { serviceWorker: { register } } as unknown as Navigator;
    const win = { document: { readyState: 'complete' }, addEventListener: vi.fn() } as unknown as Window;

    registerServiceWorker(nav, win);
    await Promise.resolve();
    await Promise.resolve();

    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
    expect(reportClientError).not.toHaveBeenCalled();
  });

  it('waits for the page load when the page is still loading', () => {
    const register = vi.fn().mockResolvedValue(undefined);
    const nav = { serviceWorker: { register } } as unknown as Navigator;
    const addEventListener = vi.fn();
    const win = { document: { readyState: 'loading' }, addEventListener } as unknown as Window;

    registerServiceWorker(nav, win);

    expect(register).not.toHaveBeenCalled();
    expect(addEventListener).toHaveBeenCalledWith('load', expect.any(Function), { once: true });
    (addEventListener.mock.calls[0][1] as () => void)();
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('does nothing where the browser has no service workers', () => {
    expect(() => registerServiceWorker({} as Navigator, {} as Window)).not.toThrow();
  });
});
