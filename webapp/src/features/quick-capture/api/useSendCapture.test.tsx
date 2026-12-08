import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { useCategories, type Category } from '@/entities/category';
import type { Account } from '@/entities/account';
import { pendingRecordsOf } from '@/entities/transaction';
import { REQUEST_TIMEOUT_CODE } from '@/shared/api';
import { memoryOfflineStorage, setOfflineStorage, useConnectivityStore, useOutboxStore } from '@/shared/lib/offline';
import { MINUS, NBSP } from '@/shared/lib/money';
import { ROUTES } from '@/shared/lib/constants/routes';
import { useUndoToastStore, visibleEntry } from '@/shared/lib/undo';
import { useCaptureStore } from '../model/captureStore';
import type { CapturedTransaction, QuickCaptureResult } from '../model/types';
import { capturedRecordKeys } from './invalidation';
import { useQuickCapture } from './mutations';
import { useSendCapture } from './useSendCapture';
import { useAssistantSheet } from '@/entities/assistant';
import { apiClient } from '@/shared/api';

/**
 * FT-114: the composer's send. The text goes to POST /api/quick-capture; the records it made — one or
 * several — open one review; nothing understood keeps the text and says so. Rendered without a DOM: the
 * hook is mounted once and `send` pressed by hand.
 */

vi.mock('./mutations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./mutations')>();
  return { ...actual, useQuickCapture: vi.fn() };
});

vi.mock('@/entities/category', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/entities/category')>();
  return { ...actual, useCategories: vi.fn() };
});

const ACCOUNTS: Account[] = [
  { id: 'card', name: 'Карта', kind: 'card', currency: 'UZS', openingBalanceMinor: 0, openingDate: '2026-10-01', isHidden: false, sortOrder: 10, balanceMinor: 0 },
];
const moves = vi.hoisted(() => ({ deleteMove: vi.fn() }));
vi.mock('@/entities/account', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/entities/account')>();
  return { ...actual, useAccounts: () => ({ data: { accounts: ACCOUNTS } }), deleteMove: moves.deleteMove };
});
vi.mock('@/entities/settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/entities/settings')>();
  return { ...actual, useSettings: () => ({ data: { defaultAccountId: 'card' } }) };
});

const user = vi.hoisted(() => ({ current: { userId: '900000001' as string | null, userName: 'Шукур', userType: 'telegram' as string | null } }));
vi.mock('@/entities/user', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/entities/user')>();
  return { ...actual, useUserStore: (selector: (state: typeof user.current) => unknown) => selector(user.current) };
});

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: vi.fn(), useLocation: vi.fn() };
});

const CATEGORIES: Category[] = [
  { id: 'c-cafe', type: 'expense', name: 'Кафе', color: 'rose', isHidden: false, isOther: false, sortOrder: 20, presetKey: 'cafe' },
  { id: 'c-tr', type: 'expense', name: 'Транспорт', color: 'sky', isHidden: false, isOther: false, sortOrder: 30, presetKey: 'transport' },
  { id: 'c-other', type: 'expense', name: 'Другое', color: 'mist', isHidden: false, isOther: true, sortOrder: 1000, presetKey: 'other' },
];

const mutateAsync = vi.fn();
const navigate = vi.fn();

function result(transactions: Array<Partial<CapturedTransaction>>, text = 'кофе 25к, такси 18к'): QuickCaptureResult {
  return {
    status: transactions.length ? 'saved' : 'no_transaction',
    text,
    transactions: transactions.map((overrides, index) => ({
      id: `t${index + 1}`, amount: 25000, amountMinor: 2_500_000, currency: 'UZS', type: 'expense', semanticType: 'expense',
      category: 'Кафе', categoryId: 'c-cafe', accountId: 'card', date: '2026-10-14', needsReview: false, countsAsRealExpense: true,
      ...overrides,
    })),
    ack: { title: '', summary: '', actions: [] },
    review: { reasons: [] },
  };
}

type SendHook = ReturnType<typeof useSendCapture>;

function Probe({ onRender }: { onRender: (hook: SendHook) => void }) {
  onRender(useSendCapture());
  return null;
}

function mountSend(client = new QueryClient()): SendHook {
  let hook: SendHook | undefined;
  renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Probe onRender={(rendered) => { hook = rendered; }} />
    </QueryClientProvider>
  );
  if (!hook) throw new Error('The hook did not render');
  return hook;
}

const shownToast = () => {
  const { stack, now } = useUndoToastStore.getState();
  return visibleEntry(stack, Math.max(now, Date.now()));
};
const sentClientIds = () => mutateAsync.mock.calls.map(([input]) => input.clientId as string);

beforeEach(() => {
  mutateAsync.mockReset();
  navigate.mockReset();
  vi.mocked(useQuickCapture).mockReturnValue({ mutateAsync, isPending: false } as unknown as ReturnType<typeof useQuickCapture>);
  vi.mocked(useCategories).mockReturnValue({ data: CATEGORIES } as unknown as ReturnType<typeof useCategories>);
  vi.mocked(useNavigate).mockReturnValue(navigate);
  vi.mocked(useLocation).mockReturnValue({ pathname: ROUTES.HOME, search: '', hash: '', key: 'home', state: null });
  useUndoToastStore.getState().clear();
  useCaptureStore.setState({ draft: 'кофе 25к, такси 18к', review: null });
  user.current = { userId: '900000001', userName: 'Шукур', userType: 'telegram' };
  setOfflineStorage(memoryOfflineStorage());
  useOutboxStore.setState({ entries: [] });
  useConnectivityStore.setState({ browserOnline: true, lost: false });
});

describe('a phrase that made records', () => {
  it('sends the text with a client id', async () => {
    mutateAsync.mockResolvedValue(result([{}]));

    await mountSend().send('кофе 25к, такси 18к');

    expect(mutateAsync).toHaveBeenCalledWith({
      text: 'кофе 25к, такси 18к',
      userId: '900000001',
      userName: 'Шукур',
      clientId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
  });

  it('opens one review of all its records and empties the field', async () => {
    mutateAsync.mockResolvedValue(result([{ id: 't1' }, { id: 't2', amountMinor: 1_800_000 }]));

    await mountSend().send('кофе 25к, такси 18к');

    const { review, draft } = useCaptureStore.getState();
    expect(review?.text).toBe('кофе 25к, такси 18к');
    expect(review?.items.map((item) => item.id)).toEqual(['t1', 't2']);
    expect(draft).toBe('');
    expect(navigate).toHaveBeenCalledWith(ROUTES.CAPTURE_REVIEW, { state: { from: ROUTES.HOME } });
  });

  it('a new send after a written one is a new capture with a new client id', async () => {
    mutateAsync.mockResolvedValue(result([{}]));
    const { send } = mountSend();

    await send('кофе 25к');
    await send('кофе 25к');

    const [first, second] = sentClientIds();
    expect(second).not.toBe(first);
  });
});

describe('a phrase that made nothing', () => {
  it('keeps the text, opens nothing and says what to write', async () => {
    mutateAsync.mockResolvedValue(result([], 'привет'));

    await mountSend().send('привет');

    expect(useCaptureStore.getState()).toMatchObject({ draft: 'кофе 25к, такси 18к', review: null });
    expect(navigate).not.toHaveBeenCalled();
    expect(shownToast()).toMatchObject({ kind: 'info', title: 'Не понял, что записать', detail: 'Напишите, что и сколько: «такси 18к»' });
    expect(shownToast()?.undo).toBeUndefined();
  });
});

describe('a transfer between own accounts the phrase made (#763)', () => {
  it('says it like the transfer form, empties the field, opens nothing; «Отменить» deletes the move', async () => {
    moves.deleteMove.mockReset().mockResolvedValue(undefined);
    mutateAsync.mockResolvedValue({
      ...result([], 'перевёл 200к с карты на наличные'),
      status: 'saved',
      transfers: [{ id: 'move-1', fromAccount: 'Карта', toAccount: 'Наличные', amountMinor: 20_000_000, currency: 'UZS', date: '2026-12-07' }],
    });

    expect(await mountSend().send('перевёл 200к с карты на наличные')).toBe('transferred');

    expect(navigate).not.toHaveBeenCalled();
    expect(useCaptureStore.getState()).toMatchObject({ draft: '', review: null });
    expect(shownToast()).toMatchObject({ kind: 'saved', title: 'Перевод записан', detail: `Карта → Наличные · 200${NBSP}000${NBSP}сум` });
    await useUndoToastStore.getState().undoVisible();
    expect(moves.deleteMove).toHaveBeenCalledWith(expect.anything(), '900000001', 'move-1');
  });
});

describe('a command over past records (#896)', () => {
  const action = { kind: 'delete' as const, ids: ['r1'] };
  beforeEach(() => useAssistantSheet.getState().close());

  it('a change made says so, empties the field, and «Отменить» sends its undo', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ success: true, data: { answer: 'Вернул как было.' } } as never);
    mutateAsync.mockResolvedValue({
      ...result([], 'вчерашнее такси было 22'),
      assistant: { answer: 'Поправил. такси: 18 000 сум → 22 000 сум.', done: { undo: { kind: 'update', edits: [{ id: 'r1', fields: { amountMinor: 1_800_000 } }] } } },
    });

    expect(await mountSend().send('вчерашнее такси было 22')).toBe('assistant');

    expect(navigate).not.toHaveBeenCalled();
    expect(useCaptureStore.getState()).toMatchObject({ draft: '', review: null });
    expect(shownToast()).toMatchObject({ kind: 'saved', title: 'Поправил. такси: 18 000 сум → 22 000 сум.' });
    await useUndoToastStore.getState().undoVisible();
    expect(post).toHaveBeenCalledWith('/ask/apply', { action: { kind: 'update', edits: [{ id: 'r1', fields: { amountMinor: 1_800_000 } }] } });
    post.mockRestore();
  });

  it('a delete to confirm opens the sheet and changes nothing yet', async () => {
    const reply = { answer: 'Удалить «такси · 18 000 сум · вчера»?', confirm: { label: 'Удалить', action } };
    mutateAsync.mockResolvedValue({ ...result([], 'удали вчерашнее такси'), assistant: reply });

    expect(await mountSend().send('удали вчерашнее такси')).toBe('assistant');

    expect(useAssistantSheet.getState().reply).toEqual(reply);
    expect(useCaptureStore.getState().draft).toBe('');
  });

  it('nothing found keeps the phrase and says so', async () => {
    mutateAsync.mockResolvedValue({ ...result([], 'удали такси'), assistant: { answer: 'Не нашёл такую запись.' } });

    expect(await mountSend().send('удали такси')).toBe('kept');

    expect(useCaptureStore.getState().draft).toBe('кофе 25к, такси 18к');
    expect(shownToast()).toMatchObject({ kind: 'info', title: 'Не нашёл такую запись.' });
    expect(useAssistantSheet.getState().reply).toBeNull();
  });
});

describe('a send that failed', () => {
  it('keeps the text and says the connection is the problem', async () => {
    mutateAsync.mockRejectedValue({ message: 'Network Error', statusCode: 0 });

    await mountSend().send('кофе 25к');

    expect(useCaptureStore.getState().draft).toBe('кофе 25к, такси 18к');
    expect(shownToast()).toMatchObject({ kind: 'info', title: 'Нет связи с сервером' });
  });

  it('that waited too long keeps the text and says the answer did not come, not that the connection is gone (FT-146)', async () => {
    mutateAsync.mockRejectedValue({ message: 'Request timed out', statusCode: 0, code: REQUEST_TIMEOUT_CODE });

    await mountSend().send('кофе 25к');

    expect(useCaptureStore.getState().draft).toBe('кофе 25к, такси 18к');
    expect(navigate).not.toHaveBeenCalled();
    expect(shownToast()).toMatchObject({ kind: 'info', title: 'Не дождался ответа', detail: 'Текст остался в поле — отправьте ещё раз' });
  });

  it('after a timeout the records are read again: the server may have written them all the same (FT-146)', async () => {
    mutateAsync.mockRejectedValue({ message: 'Request timed out', statusCode: 0, code: REQUEST_TIMEOUT_CODE });
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    const outcome = await mountSend(client).send('кофе 25к');

    expect(outcome).toBe('timed-out');
    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual(capturedRecordKeys('900000001'));
  });

  it('a send that got an answer, even a refusal, does not read them again', async () => {
    mutateAsync.mockRejectedValue({ message: 'Request failed', statusCode: 502 });
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    const outcome = await mountSend(client).send('кофе 25к');

    expect(outcome).toBe('kept');
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('a press again after a timeout sends the same client id: the server may have written it after all', async () => {
    mutateAsync.mockRejectedValueOnce({ message: 'Request timed out', statusCode: 0, code: REQUEST_TIMEOUT_CODE }).mockResolvedValueOnce(result([{}]));
    const { send } = mountSend();

    await send('кофе 25к');
    await send('кофе 25к');

    const [first, second] = sentClientIds();
    expect(second).toBe(first);
  });

  it('a press again sends the same client id, so a lost answer does not write twice (FT-106)', async () => {
    mutateAsync.mockRejectedValueOnce({ message: 'timeout', statusCode: 0 }).mockResolvedValueOnce(result([{}]));
    const { send } = mountSend();

    await send('кофе 25к');
    await send('кофе 25к');

    const [first, second] = sentClientIds();
    expect(second).toBe(first);
  });

  it('a record the server could not write (500, #299) keeps the text and says to try again; the press again sends the same client id', async () => {
    mutateAsync
      .mockRejectedValueOnce({ message: 'The capture was not saved, send it again', statusCode: 500, code: 'INTERNAL_ERROR' })
      .mockResolvedValueOnce(result([{}]));
    const { send } = mountSend();

    expect(await send('кофе 25к')).toBe('kept');
    expect(useCaptureStore.getState().draft).toBe('кофе 25к, такси 18к');
    expect(navigate).not.toHaveBeenCalled();
    expect(shownToast()).toMatchObject({ kind: 'info', title: 'Не удалось записать', detail: 'Текст остался в поле — попробуйте ещё раз' });

    expect(await send('кофе 25к')).toBe('review');
    const [first, second] = sentClientIds();
    expect(second).toBe(first);
  });
});

/**
 * FT-129, OfflineBar.md, board «Главная без связи»: without a connection a simple phrase is read on the device — «такси
 * 18к, кофе 25к» is two records — and written into the outbox; the field is emptied and the toast says they go with the
 * connection. A phrase the device cannot read keeps the text and says what it understands.
 */
describe('a phrase without a connection', () => {
  beforeEach(() => {
    useConnectivityStore.setState({ browserOnline: false });
  });

  it('is read on the device into its records, written there, and the field is emptied', async () => {
    useCaptureStore.setState({ draft: 'такси 18к, кофе 25к' });

    await mountSend().send('такси 18к, кофе 25к');

    expect(mutateAsync).not.toHaveBeenCalled();
    expect(pendingRecordsOf('900000001')).toEqual([
      expect.objectContaining({ note: 'Такси', amountMinor: 1_800_000, categoryId: 'c-tr', accountId: 'card' }),
      expect.objectContaining({ note: 'Кофе', amountMinor: 2_500_000, categoryId: 'c-cafe', accountId: 'card' }),
    ]);
    expect(useCaptureStore.getState().draft).toBe('');
    expect(navigate).not.toHaveBeenCalled();
    expect(shownToast()).toMatchObject({ kind: 'saved', title: 'Записано на этом устройстве', detail: '2 записи · отправятся со связью' });
  });

  it('one record names itself in the toast', async () => {
    await mountSend().send('такси 18к');

    expect(shownToast()?.detail).toBe(`Такси · ${MINUS}18${NBSP}000${NBSP}сум · отправится со связью`);
  });

  it('a phrase the device cannot read stays in the field, and the toast says what it understands', async () => {
    useCaptureStore.setState({ draft: 'вчера ужинали с друзьями' });

    await mountSend().send('вчера ужинали с друзьями');

    expect(pendingRecordsOf('900000001')).toEqual([]);
    expect(useCaptureStore.getState().draft).toBe('вчера ужинали с друзьями');
    expect(shownToast()).toMatchObject({
      kind: 'info',
      title: 'Без связи понимаю только «что и сколько»',
      detail: 'Например: «такси 18к» или «обед 45 000, кофе 25к»',
    });
  });

  it('dollars without a dollar account are not written, and the toast says why', async () => {
    useCaptureStore.setState({ draft: '55$' });

    await mountSend().send('55$');

    expect(pendingRecordsOf('900000001')).toEqual([]);
    expect(useCaptureStore.getState().draft).toBe('55$');
    expect(shownToast()).toMatchObject({ kind: 'info', title: 'Нет долларового счёта' });
  });

  // #422: the server refuses more than 1 000 000 000 — the device does not write what it would drop later
  it('an amount over the limit is not written, the text stays, and the toast says why in the words of the server', async () => {
    useCaptureStore.setState({ draft: 'машина 1200 млн' });

    await mountSend().send('машина 1200 млн');

    expect(pendingRecordsOf('900000001')).toEqual([]);
    expect(useCaptureStore.getState().draft).toBe('машина 1200 млн');
    expect(shownToast()).toMatchObject({
      kind: 'info',
      title: 'Не записал: машина',
      detail: `Сумма больше 1${NBSP}000${NBSP}000${NBSP}000`,
    });
  });

  it('exactly the limit is written', async () => {
    await mountSend().send('машина 1000 млн');

    expect(pendingRecordsOf('900000001')).toEqual([expect.objectContaining({ amountMinor: 100_000_000_000 })]);
  });

  it('one part over the limit keeps the whole phrase and names the part', async () => {
    useCaptureStore.setState({ draft: 'кофе 25к, машина 1200 млн' });

    await mountSend().send('кофе 25к, машина 1200 млн');

    expect(pendingRecordsOf('900000001')).toEqual([]);
    expect(useCaptureStore.getState().draft).toBe('кофе 25к, машина 1200 млн');
    expect(shownToast()).toMatchObject({
      kind: 'info',
      title: 'Не записал фразу',
      detail: `Машина — сумма больше 1${NBSP}000${NBSP}000${NBSP}000`,
    });
  });

  it('an amount without words is named by its category', async () => {
    await mountSend().send('1200 млн');

    expect(shownToast()).toMatchObject({ title: 'Не записал: другое' });
  });
});
