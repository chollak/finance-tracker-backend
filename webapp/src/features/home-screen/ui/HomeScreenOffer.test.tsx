// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useUserStore } from '@/entities/user';
import { transactionKeys } from '@/entities/transaction/api/keys';
import { HomeScreenOffer, HOME_SCREEN_OFFER } from './HomeScreenOffer';

/** #836: Home offers the icon once, after 3 records, only where Telegram can add it. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const USER = '900000836';

let host: HTMLDivElement;
let root: Root;
let add: ReturnType<typeof vi.fn>;

function telegram(status: string) {
  add = vi.fn();
  (window as unknown as { Telegram?: unknown }).Telegram = {
    WebApp: {
      initData: 'query_id=1',
      isVersionAtLeast: () => true,
      checkHomeScreenStatus: (done: (s: string) => void) => done(status),
      addToHomeScreen: add,
      onEvent: vi.fn(),
      offEvent: vi.fn(),
    },
  };
}

async function render(records: number) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(transactionKeys.recent(USER, 5), Array.from({ length: records }, (_, i) => ({ id: `r${i}` })));
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <HomeScreenOffer />
      </QueryClientProvider>
    );
  });
  await act(async () => {});
}

beforeEach(() => {
  localStorage.clear();
  useUserStore.setState({ userId: USER, userType: 'telegram', telegramId: USER, userName: 'Test', signedOut: false });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete (window as unknown as { Telegram?: unknown }).Telegram;
});

describe('HomeScreenOffer', () => {
  it('shows after 3 records where the icon is missing; a press asks Telegram and closes the offer for good', async () => {
    telegram('missed');
    await render(3);
    expect(host.textContent).toContain(HOME_SCREEN_OFFER.title);

    await act(async () => host.querySelector<HTMLButtonElement>('button')!.click());
    expect(add).toHaveBeenCalledTimes(1);
    expect(host.textContent).toBe('');

    await render(5);
    expect(host.textContent).toBe('');
  });

  it('«Не сейчас» closes it for good', async () => {
    telegram('unknown');
    await render(4);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Не сейчас"]')!.click());
    expect(host.textContent).toBe('');
  });

  it.each([
    ['fewer than 3 records', 'missed', 2],
    ['the icon already added', 'added', 5],
    ['a platform without icons', 'unsupported', 5],
  ])('stays hidden with %s', async (_what, status, records) => {
    telegram(status);
    await render(records);
    expect(host.textContent).toBe('');
  });

  it('stays hidden outside Telegram', async () => {
    await render(5);
    expect(host.textContent).toBe('');
  });
});
