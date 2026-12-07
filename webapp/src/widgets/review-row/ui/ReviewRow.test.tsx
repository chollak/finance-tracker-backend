// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { useUserStore } from '@/entities/user';
import { apiClient } from '@/shared/api';
import { ReviewRow } from './ReviewRow';
import { reviewRowTitle } from '../lib/reviewRowTitle';

/**
 * #765: «Проверить · N» under the month tiles while records the parse was unsure of wait for a look, as on Home of the
 * iOS app; it opens them in History. Nothing when there is none.
 */

vi.mock('@/shared/api/client', () => {
  const pending = () => new Promise<never>(() => {});
  return { apiClient: { get: vi.fn(pending), post: vi.fn(pending), put: vi.fn(pending), patch: vi.fn(pending), delete: vi.fn(pending) } };
});

const USER_ID = '900000001';
let root: Root;
let container: HTMLDivElement;
let router: ReturnType<typeof createMemoryRouter>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  useUserStore.setState({ userId: USER_ID, userType: 'telegram', telegramId: USER_ID, userName: 'Шукур', username: null, signedOut: false });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

async function renderRow(count: number) {
  vi.mocked(apiClient.get).mockReset().mockImplementation(async (url: string) => {
    if (url.startsWith('/transactions?') && url.includes('needsReview=true')) {
      return { success: true, data: { items: count ? [{ id: 'r1' }] : [], nextCursor: null, summary: { count } } } as never;
    }
    return new Promise<never>(() => {});
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  router = createMemoryRouter(
    [
      { path: '/', element: <ReviewRow /> },
      { path: '/transactions', element: <p>Проверить список</p> },
    ],
    { initialEntries: ['/'] }
  );
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    );
  });
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

describe('«Проверить · N» on Home (#765)', () => {
  it('asks the server for the records to check, one row read, the count from the summary', async () => {
    await renderRow(3);

    expect(vi.mocked(apiClient.get)).toHaveBeenCalledWith('/transactions?needsReview=true&limit=1');
    const link = container.querySelector('a');
    expect(link?.textContent).toContain(reviewRowTitle(3));
    expect(link?.getAttribute('aria-label')).toBe(`${reviewRowTitle(3)}: записи под вопросом`);
  });

  it('opens them in History as «Проверить»', async () => {
    await renderRow(2);

    await act(async () => container.querySelector('a')!.click());

    expect(router.state.location.pathname).toBe('/transactions');
    expect(router.state.location.search).toBe('?review=1');
  });

  it('is not there when nothing waits', async () => {
    await renderRow(0);

    expect(container.querySelector('a')).toBeNull();
  });

  it('reads «Проверить · 3» with a non-breaking space before the dot', () => {
    expect(reviewRowTitle(3)).toBe('Проверить · 3');
  });
});
