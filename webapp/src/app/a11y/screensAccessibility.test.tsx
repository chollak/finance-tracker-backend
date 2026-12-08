// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import axe from 'axe-core';
import { useUserStore } from '@/entities/user';
import { apiClient } from '@/shared/api';
import { appRoutes } from '../router/appRoutes';
import { ignoreWindowScroll, until } from '../router/screenTesting';
import fixture from './screens.fixture.json';

/**
 * #838: every main screen of the Mini App, drawn on a month of test records (`npm run seed:test`, answers recorded
 * from the stand into screens.fixture.json), passes axe-core without a serious or critical violation: roles, names of
 * buttons and links, labels, lists, landmarks, ARIA that means what it says.
 *
 * Not here, and why:
 * - colour contrast — jsdom draws nothing; the pairs of Пастель's tokens are checked in tokenContrast.test.ts, and a
 *   Playwright run of axe on the stand (light and dark, 2026-12-08) found no contrast violation;
 * - `label-content-name-mismatch` — the names of rows say more than their text on purpose («Кафе, −25 000 сум, Кофе.
 *   Открыть»: the currency and the action), and begin with the visible name, so voice control finds them by it;
 * - `meta-viewport` — index.html is not part of a rendered screen; zoom is off in Telegram's WebView by design.
 */

vi.mock('@/shared/api/client', () => ({
  apiClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  onSessionLost: vi.fn(),
}));

const ANSWERS = fixture as Record<string, unknown>;

/** The recorded answer: by path and query, else by path (a month's dates differ from the day they were recorded). */
function answer(endpoint: string): unknown {
  if (endpoint in ANSWERS) return ANSWERS[endpoint];
  const path = endpoint.split('?')[0];
  // One record (the record sheet): from the recorded History
  const record = path.match(/^\/transactions\/([\w-]+)$/)?.[1];
  if (record) {
    const items = (ANSWERS['/transactions'] as { data: { items: { id: string }[] } }).data.items;
    const found = items.find((item) => item.id === record);
    if (found) return { success: true, data: found };
  }
  const byPath = Object.keys(ANSWERS).find((key) => key.split('?')[0] === path);
  if (byPath) return ANSWERS[byPath];
  throw Object.assign(new Error(`No recorded answer for ${endpoint}`), { status: 404 });
}

/** Each screen with a text it shows only once its records are drawn, not while loading or on a failure. */
const SCREENS: { path: string; ready: string }[] = [
  { path: '/', ready: 'Uztelecom' },
  { path: '/transactions', ready: 'Uztelecom' },
  { path: '/analytics', ready: 'По категориям' },
  { path: '/more', ready: 'Категории' },
  { path: '/accounts', ready: 'Наличные' },
  { path: '/more/categories', ready: 'Продукты' },
  { path: '/add', ready: 'Сумма' },
  { path: '/audit', ready: 'Первая ревизия' },
];

async function seriousViolations(scope: Element = container): Promise<string[]> {
  const result = await axe.run(scope, { rules: RULES_OFF, resultTypes: ['violations'] });
  return result.violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map((violation) => `${violation.id} (${violation.impact}): ${violation.nodes.map((node) => node.html.slice(0, 160)).join(' | ')}`);
}

const RULES_OFF = { 'color-contrast': { enabled: false }, 'label-content-name-mismatch': { enabled: false } };

let root: Root;
let container: HTMLDivElement;
let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  ignoreWindowScroll();
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(apiClient.get).mockImplementation(async (endpoint: string) => answer(endpoint) as never);
  const userId = '900000001';
  useUserStore.setState({ userId, userType: 'telegram', telegramId: userId, userName: 'Test', signedOut: false });
  document.documentElement.lang = 'ru';
  document.title = 'Kapelka';
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  logged.mockRestore();
});

async function open(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    );
  });
}

describe('the screens of the Mini App pass axe (#838)', () => {
  it.each(SCREENS)('$path', async ({ path, ready }) => {
    await open(path);
    await until(() => (document.body.textContent ?? '').includes(ready) && !document.querySelector('[aria-busy="true"]'), 10_000);

    expect(container.querySelectorAll('button, a').length).toBeGreaterThan(0);
    expect(await seriousViolations()).toEqual([]);
  }, 20_000);

  it('the record sheet, opened from a row of History', async () => {
    await open('/transactions');
    await until(() => (document.body.textContent ?? '').includes('Uztelecom'), 10_000);
    const row = [...container.querySelectorAll<HTMLButtonElement>('button[aria-label$="Открыть"]')][0];
    await act(async () => row.click());
    await until(() => document.querySelector('[role="dialog"]') !== null && !document.querySelector('[role="dialog"] [aria-busy="true"]'), 10_000);

    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Удалить операцию');
    expect(await seriousViolations(dialog)).toEqual([]);
  }, 20_000);

  it('the check itself sees a button without a name', async () => {
    await act(async () => root.render(<button type="button"><svg aria-hidden="true" /></button>));

    expect((await seriousViolations()).join()).toContain('button-name');
  });
});
