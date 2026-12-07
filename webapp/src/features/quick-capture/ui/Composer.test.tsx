// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { useEffect } from 'react';
import type { Account } from '@/entities/account';
import type { Category } from '@/entities/category';
import type { FrequentRecord } from '@/entities/transaction';
import { useUserStore } from '@/entities/user';
import { ROUTES } from '@/shared/lib/constants/routes';
import { NBSP } from '@/shared/lib/money';
import { useUndoToastStore, visibleEntry } from '@/shared/lib/undo';
import { memoryOfflineStorage, setOfflineStorage, useConnectivityStore, useOutboxStore } from '@/shared/lib/offline';
import { QUICK_CAPTURE_TIMEOUT_MS } from '../api/mutations';
import { CAPTURE_TIMED_OUT, RECEIPT_NOT_YET } from '../model/captureNotices';
import { useCaptureStore } from '../model/captureStore';
import { Composer } from './Composer';

/**
 * FT-114: the composer as Home mounts it. There is no microphone (#314: voice is in the bot and the iOS app); the
 * empty field's round button puts the cursor in the field. The camera says receipts are not here yet (FT-135); the quick chips are the user's frequent expenses, and the
 * four starters of the prototype when the frequent ones could not be read. Rendered in jsdom.
 */

const CATEGORIES: Category[] = [
  { id: 'c-gro', type: 'expense', name: 'Продукты', color: 'peach', isHidden: false, isOther: false, sortOrder: 10, presetKey: 'groceries' },
  { id: 'c-cafe', type: 'expense', name: 'Кафе', color: 'rose', isHidden: false, isOther: false, sortOrder: 20, presetKey: 'cafe' },
  { id: 'c-tr', type: 'expense', name: 'Транспорт', color: 'sky', isHidden: false, isOther: false, sortOrder: 30, presetKey: 'transport' },
];

const ACCOUNTS: Account[] = [
  { id: 'card', name: 'Карта', kind: 'card', currency: 'UZS', openingBalanceMinor: 0, openingDate: '2026-10-01', isHidden: false, sortOrder: 10, balanceMinor: 0 },
];

const SAMSA: FrequentRecord = { categoryId: 'c-cafe', note: 'Самса', amountMinor: 1_200_000, currency: 'UZS', accountId: 'card', count: 4 };

const frequent = vi.hoisted(() => ({ current: { data: undefined as unknown, isError: false } }));

vi.mock('@/entities/transaction', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/entities/transaction')>();
  return { ...actual, useFrequentRecords: () => frequent.current };
});
vi.mock('@/entities/category', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/entities/category')>();
  return { ...actual, useCategories: () => ({ data: CATEGORIES }) };
});
vi.mock('@/entities/account', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/entities/account')>();
  return { ...actual, useAccounts: () => ({ data: { accounts: ACCOUNTS } }) };
});
vi.mock('@/entities/settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/entities/settings')>();
  return { ...actual, useSettings: () => ({ data: { defaultAccountId: 'card' } }) };
});

const USER_ID = '900000001';
const STARTERS = ['Кофе', 'Такси', 'Обед', 'Продукты'];

let root: Root | null = null;
let container: HTMLDivElement;
let shownPath = '';

/** Where the app went: the path the router is on. */
function Where() {
  const { pathname } = useLocation();
  useEffect(() => {
    shownPath = pathname;
  });
  return null;
}

async function renderComposer(): Promise<void> {
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[ROUTES.HOME]}>
          <Composer />
          <Where />
        </MemoryRouter>
      </QueryClientProvider>
    );
  });
}

async function press(label: string): Promise<void> {
  const target = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!target) throw new Error(`No button «${label}»`);
  await act(async () => {
    target.click();
  });
}

/** The names on the quick chips, in their order. */
const chipNames = () =>
  [...container.querySelectorAll('[aria-label="Частые операции"] button')].map((chip) => chip.querySelector('span')?.textContent);

const shownToast = () => visibleEntry(useUndoToastStore.getState().stack, Date.now());

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  frequent.current = { data: [SAMSA], isError: false };
  useUndoToastStore.getState().clear();
  useCaptureStore.setState({ draft: '', review: null });
  useUserStore.setState({ userId: USER_ID, userType: 'telegram', telegramId: USER_ID, userName: 'Шукур' });
  setOfflineStorage(memoryOfflineStorage());
  useOutboxStore.setState({ entries: [] });
  useConnectivityStore.setState({ browserOnline: true, lost: false });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
});

describe('the round button of an empty field and the camera', () => {
  it('the round button puts the cursor in the field and promises nothing (#314)', async () => {
    await renderComposer();

    await press('Напишите, что записать');

    expect(document.activeElement).toBe(container.querySelector('input'));
    expect(shownToast()).toBeNull();
    expect(shownPath).toBe(ROUTES.HOME);
    expect(container.textContent).not.toMatch(/Голос/);
    expect(container.querySelector('[aria-label*="Голос"]')).toBeNull();
  });

  it('the camera says receipts are not here yet', async () => {
    await renderComposer();

    await press('Фото чека');

    expect(shownToast()).toMatchObject({ kind: 'info', title: RECEIPT_NOT_YET.title, detail: RECEIPT_NOT_YET.detail });
  });
});

describe('the quick chips', () => {
  it('are the user’s frequent expenses', async () => {
    await renderComposer();

    expect(chipNames()).toEqual(['Самса']);
    expect(container.querySelector(`button[aria-label="Записать сразу: Самса, 12${NBSP}000${NBSP}сум"]`)).not.toBeNull();
  });

  it('are the four starters when the frequent ones could not be read', async () => {
    frequent.current = { data: undefined, isError: true };

    await renderComposer();

    expect(chipNames()).toEqual(STARTERS);
  });
});

/**
 * FT-146: after a send the field says «Распознаю…» at once and the round button waits with pulsing dots, until the
 * server answers or fails. The wait has an end on the device too: with no answer in QUICK_CAPTURE_TIMEOUT_MS the toast
 * says so and the phrase stays in the field, to send again. Real mutation, `fetch` stubbed.
 */
describe('sending a phrase (FT-146)', () => {
  const PHRASE = 'кофе 25к';
  const SAVED = {
    success: true,
    data: {
      status: 'saved',
      text: PHRASE,
      transactions: [
        {
          id: 't1', amount: 25000, amountMinor: 2_500_000, currency: 'UZS', type: 'expense', semanticType: 'expense', category: 'Кафе',
          categoryId: 'c-cafe', accountId: 'card', date: '2026-10-14', needsReview: false, countsAsRealExpense: true,
        },
      ],
      debts: [],
      ack: { title: '', summary: '', actions: [] },
      review: { reasons: [] },
    },
  };

  /** The answer of POST /api/quick-capture, given by hand; every other request gets an empty list. */
  let answer: { resolve: (response: Response) => void } | null;
  let captureSignal: AbortSignal | undefined;

  const status = () => container.querySelector('[role="status"][aria-live="polite"]')?.textContent ?? null;
  const field = () => container.querySelector<HTMLInputElement>('input[type="text"]');

  /**
   * Lets `ms` pass, then a few more. TanStack Query tells the screen about a mutation's state on the next tick
   * (`setTimeout(0)`), which fake timers hold until time moves — and a zero timer set while time is moving is due 1 ms
   * later — and a settled request needs a few promise hops to get there.
   */
  async function wait(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
      for (let tick = 0; tick < 5; tick += 1) await vi.advanceTimersByTimeAsync(1);
    });
  }

  async function typeAndSend(text: string): Promise<void> {
    await act(async () => {
      useCaptureStore.setState({ draft: text });
    });
    await act(async () => {
      container.querySelector<HTMLFormElement>('form')!.requestSubmit();
    });
    await wait(0);
  }

  async function serverAnswers(body: unknown, statusCode = 200): Promise<void> {
    await act(async () => {
      answer?.resolve(new Response(JSON.stringify(body), { status: statusCode, headers: { 'Content-Type': 'application/json' } }));
    });
    await wait(0);
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    answer = null;
    captureSignal = undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        if (!String(url).endsWith('/quick-capture')) {
          return Promise.resolve(new Response(JSON.stringify({ success: true, data: [] }), { status: 200 }));
        }
        captureSignal = init?.signal ?? undefined;
        return new Promise<Response>((resolve, reject) => {
          answer = { resolve };
          init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
        });
      })
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('says «Распознаю…» right after the send, before any answer', async () => {
    await renderComposer();
    expect(status()).toBe('');

    await typeAndSend(PHRASE);

    expect(status()).toBe('Распознаю…');
    expect(field()?.value).toBe(PHRASE);
    const round = container.querySelector('button[type="submit"]');
    expect(round?.getAttribute('aria-busy')).toBe('true');
    expect(round?.getAttribute('aria-label')).toBe('Распознаю…');
  });

  it('waits for the server’s own worst case: an answer after both AI attempts (~41 s) still opens the review', async () => {
    await renderComposer();
    await typeAndSend(PHRASE);

    await wait(42_000);
    expect(status()).toBe('Распознаю…');
    expect(captureSignal?.aborted).toBe(false);

    await serverAnswers(SAVED);

    expect(shownPath).toBe(ROUTES.CAPTURE_REVIEW);
    expect(shownToast()?.title).not.toBe(CAPTURE_TIMED_OUT.title);
  });

  it('stops when the records came: the review opens', async () => {
    await renderComposer();
    await typeAndSend(PHRASE);

    await serverAnswers(SAVED);

    expect(status()).toBe('');
    expect(shownPath).toBe(ROUTES.CAPTURE_REVIEW);
  });

  const TAXI = { description: 'такси', category: 'Транспорт', type: 'expense', date: '2026-10-14' };

  it('«кофе 25к, такси»: the review opens with the coffee and says the taxi was not written (#304)', async () => {
    await renderComposer();
    await typeAndSend('кофе 25к, такси');

    await serverAnswers({ ...SAVED, data: { ...SAVED.data, text: 'кофе 25к, такси', withoutAmount: [TAXI] } });

    expect(shownPath).toBe(ROUTES.CAPTURE_REVIEW);
    expect(useCaptureStore.getState().review?.withoutAmount).toEqual(['такси']);
  });

  it('«такси» alone: not «Не понял», but that it was not written without an amount; the phrase stays (#304)', async () => {
    await renderComposer();
    await typeAndSend('такси');

    await serverAnswers({
      success: true,
      data: {
        status: 'no_transaction', text: 'такси', transactions: [], debts: [], withoutAmount: [TAXI],
        ack: { title: 'Не нашёл операцию', summary: '', actions: [] }, review: { reasons: [] },
      },
    });

    expect(shownPath).toBe(ROUTES.HOME);
    expect(field()?.value).toBe('такси');
    expect(shownToast()).toMatchObject({ kind: 'info', title: 'Без суммы, не записал: такси', detail: 'Напишите с\u00a0суммой' });
  });

  const CAR = { description: 'машина', reason: 'amount_too_large' };

  it('«кофе 25к, машина 1.2 млрд»: the review opens with the coffee and keeps what the server did not write (#558)', async () => {
    await renderComposer();
    await typeAndSend('кофе 25к, машина 1.2 млрд');

    await serverAnswers({ ...SAVED, data: { ...SAVED.data, text: 'кофе 25к, машина 1.2 млрд', notWritten: [CAR] } });

    expect(shownPath).toBe(ROUTES.CAPTURE_REVIEW);
    expect(useCaptureStore.getState().review?.notWritten).toEqual([CAR]);
  });

  it('«машина 1.2 млрд» alone: not «Не понял», but what was not written and why; the phrase stays (#558)', async () => {
    await renderComposer();
    await typeAndSend('машина 1.2 млрд');

    await serverAnswers({
      success: true,
      data: {
        status: 'no_transaction', text: 'машина 1.2 млрд', transactions: [], debts: [], notWritten: [CAR],
        ack: { title: 'Не записал', summary: 'Машина — сумма больше 1 000 000 000', actions: [] }, review: { reasons: [] },
      },
    });

    expect(shownPath).toBe(ROUTES.HOME);
    expect(field()?.value).toBe('машина 1.2 млрд');
    expect(shownToast()).toMatchObject({ kind: 'info', title: 'Не записал: машина', detail: 'Сумма больше 1\u00a0000\u00a0000\u00a0000' });
  });

  it('stops when the send failed, and the phrase stays in the field', async () => {
    await renderComposer();
    await typeAndSend(PHRASE);

    await serverAnswers({ success: false, error: { code: 'EXTERNAL_SERVICE_ERROR', message: 'Request timed out.' } }, 502);

    expect(status()).toBe('');
    expect(field()?.value).toBe(PHRASE);
    // The AI did not answer: the toast says so, offers manual entry and stays 7 seconds to read (Mini App audit 2026-12)
    expect(shownToast()).toMatchObject({ kind: 'info', title: 'Не получилось разобрать текст', showMs: 7000 });
  });

  it('gives up after QUICK_CAPTURE_TIMEOUT_MS: the toast says so and the phrase stays in the field', async () => {
    await renderComposer();
    await typeAndSend(PHRASE);

    await wait(QUICK_CAPTURE_TIMEOUT_MS - 1_000);
    expect(status()).toBe('Распознаю…');
    expect(captureSignal?.aborted).toBe(false);

    await wait(1_000);

    expect(captureSignal?.aborted).toBe(true);
    expect(status()).toBe('');
    expect(field()?.value).toBe(PHRASE);
    expect(shownPath).toBe(ROUTES.HOME);
    expect(shownToast()).toMatchObject({
      kind: 'info',
      title: CAPTURE_TIMED_OUT.title,
      detail: CAPTURE_TIMED_OUT.detail,
    });
  });

  it('after the timeout the field has the focus again, to send once more', async () => {
    await renderComposer();
    await typeAndSend(PHRASE);
    expect(document.activeElement).not.toBe(field());

    await wait(QUICK_CAPTURE_TIMEOUT_MS);

    expect(document.activeElement).toBe(field());
    expect(container.querySelector('button[type="submit"]')?.getAttribute('aria-label')).toBe('Распознать текст');
  });

  it('a failed send that got an answer leaves the focus where it was', async () => {
    await renderComposer();
    await typeAndSend(PHRASE);

    await serverAnswers({ success: false, error: { code: 'EXTERNAL_SERVICE_ERROR' } }, 502);

    expect(document.activeElement).not.toBe(field());
  });
});

/**
 * FT-129, OfflineBar.md, boards «Главная без связи», «Чек без связи»: without a connection the camera opens its honest
 * screen — receipts are read on the server — with «Ввести вручную». There is no microphone, online or not (#314).
 */
describe('without a connection', () => {
  beforeEach(() => {
    useConnectivityStore.setState({ browserOnline: false });
  });

  it('the round button of an empty field puts the cursor in the field, as online', async () => {
    await renderComposer();

    await press('Напишите, что записать');

    expect(document.activeElement).toBe(container.querySelector('input'));
    expect(shownPath).toBe(ROUTES.HOME);
  });

  it('the camera opens «Чек читается только со связью»', async () => {
    await renderComposer();

    await press('Фото чека');

    expect(shownPath).toBe(ROUTES.RECEIPT_OFFLINE);
  });
});
