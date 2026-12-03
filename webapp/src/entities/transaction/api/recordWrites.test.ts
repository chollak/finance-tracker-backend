import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { apiClient } from '@/shared/api';
import { deleteRecord, restoreRecord } from './serverRecords';
import type { Transaction } from '@/shared/types';
import { transactionKeys } from './keys';
import { deleteTransaction, patchTransaction, restoreTransaction } from './mutations';

/**
 * FT-115: the record sheet saves every change at once through `patchTransaction` and brings a deleted record
 * back through `restoreTransaction`. The record is the server's (PUT, POST restore).
 */

vi.mock('@/shared/api', async () => {
  const { requestFailure } = await vi.importActual<typeof import('@/shared/api/requestFailure')>('@/shared/api/requestFailure');
  return { apiClient: { put: vi.fn(), post: vi.fn(), get: vi.fn() }, requestFailure };
});
vi.mock('./serverRecords', () => ({ createRecord: vi.fn(), deleteRecord: vi.fn(), restoreRecord: vi.fn() }));

const SAVED: Transaction = {
  id: 't4', type: 'expense', amount: 145000, amountMinor: 14_500_000, currency: 'UZS', category: 'Кафе', categoryId: 'c-cafe',
  accountId: 'card', date: '2026-10-14', description: 'Обед с командой', userId: 'u1',
};

let client: QueryClient;

beforeEach(() => {
  vi.mocked(apiClient.put).mockReset();
  vi.mocked(apiClient.post).mockReset();
  vi.mocked(restoreRecord).mockReset();
  vi.mocked(deleteRecord).mockReset();
  client = new QueryClient();
});

describe('a change of a saved record (server)', () => {
  it('is one PUT of the changed fields; the answer becomes the record the sheet shows', async () => {
    vi.mocked(apiClient.put).mockResolvedValue({ data: SAVED });

    await patchTransaction(client, { id: 't4', userId: '900000001', patch: { date: '2026-10-14' } });

    expect(apiClient.put).toHaveBeenCalledWith('/transactions/t4', { date: '2026-10-14' });
    expect(client.getQueryData(transactionKeys.record('t4'))).toEqual(SAVED);
  });

  it('a new type goes with its category and its meaning', async () => {
    vi.mocked(apiClient.put).mockResolvedValue({ data: SAVED });

    await patchTransaction(client, { id: 't4', userId: '900000001', patch: { type: 'income', categoryId: 'c-zp', semanticType: 'income' } });

    expect(apiClient.put).toHaveBeenCalledWith('/transactions/t4', { type: 'income', categoryId: 'c-zp', semanticType: 'income' });
  });

  it('refreshes what shows the record: lists, balances, totals', async () => {
    vi.mocked(apiClient.put).mockResolvedValue({ data: SAVED });
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await patchTransaction(client, { id: 't4', userId: '900000001', patch: { categoryId: 'c-pr' } });

    const keys = invalidate.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));
    expect(keys).toContain(JSON.stringify(transactionKeys.recent('900000001')));
    expect(keys).toContain(JSON.stringify(transactionKeys.history('900000001')));
    expect(keys).toContain(JSON.stringify(transactionKeys.totals('900000001')));
  });
});

/**
 * #583: a record deleted elsewhere — another device, the bot — answers a change or a delete with 404. The device
 * forgets the record it read and reads the lists again, so the record does not stay or come back in them.
 */
describe('a record deleted elsewhere (404)', () => {
  const GONE = { statusCode: 404, message: 'Transaction not found' };

  it('a change still fails, but the record is forgotten and the lists are read again', async () => {
    vi.mocked(apiClient.put).mockRejectedValue(GONE);
    client.setQueryData(transactionKeys.record('t4'), SAVED);
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await expect(patchTransaction(client, { id: 't4', userId: '900000001', patch: { date: '2026-10-14' } })).rejects.toBe(GONE);

    expect(client.getQueryData(transactionKeys.record('t4'))).toBeUndefined();
    const keys = invalidate.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));
    expect(keys).toContain(JSON.stringify(transactionKeys.recent('900000001')));
    expect(keys).toContain(JSON.stringify(transactionKeys.history('900000001')));
  });

  it('a change refused otherwise leaves the record and the lists as they are', async () => {
    vi.mocked(apiClient.put).mockRejectedValue({ statusCode: 400, message: 'Validation failed' });
    client.setQueryData(transactionKeys.record('t4'), SAVED);
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await expect(patchTransaction(client, { id: 't4', userId: '900000001', patch: { date: '2026-10-14' } })).rejects.toMatchObject({ statusCode: 400 });

    expect(client.getQueryData(transactionKeys.record('t4'))).toEqual(SAVED);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('a delete of it is done: the record is forgotten and the lists are read again', async () => {
    vi.mocked(deleteRecord).mockRejectedValue(GONE);
    client.setQueryData(transactionKeys.record('t4'), SAVED);
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await expect(deleteTransaction(client, { id: 't4', userId: '900000001' })).resolves.toBe('gone');

    expect(client.getQueryData(transactionKeys.record('t4'))).toBeUndefined();
    const keys = invalidate.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));
    expect(keys).toContain(JSON.stringify(transactionKeys.recent('900000001')));
  });

  it('a record forgotten after a 404 of a change is not known again by «Отменить» — it was not deleted here (#588)', async () => {
    vi.mocked(apiClient.put).mockRejectedValue(GONE);
    vi.mocked(restoreRecord).mockResolvedValue(undefined);
    client.setQueryData(transactionKeys.record('t4'), SAVED);

    await expect(patchTransaction(client, { id: 't4', userId: '900000001', patch: { date: '2026-10-14' } })).rejects.toBe(GONE);
    await restoreTransaction(client, { id: 't4', userId: '900000001' });

    expect(client.getQueryData(transactionKeys.record('t4'))).toBeUndefined();
  });

  it('a record gone at a delete is not known again by «Отменить» either — it was not deleted here (#592)', async () => {
    vi.mocked(deleteRecord).mockRejectedValue(GONE);
    vi.mocked(restoreRecord).mockResolvedValue(undefined);
    client.setQueryData(transactionKeys.record('t4'), SAVED);

    await expect(deleteTransaction(client, { id: 't4', userId: '900000001' })).resolves.toBe('gone');
    await restoreTransaction(client, { id: 't4', userId: '900000001' });

    expect(client.getQueryData(transactionKeys.record('t4'))).toBeUndefined();
  });

  it('a delete refused otherwise, or not answered, still fails', async () => {
    vi.mocked(deleteRecord).mockRejectedValueOnce({ statusCode: 400, message: 'Bad id' }).mockRejectedValueOnce({ statusCode: 0, message: 'offline' });

    await expect(deleteTransaction(client, { id: 't4', userId: '900000001' })).rejects.toMatchObject({ statusCode: 400 });
    await expect(deleteTransaction(client, { id: 't4', userId: '900000001' })).rejects.toMatchObject({ statusCode: 0 });
  });
});

describe('«Отменить» after a delete', () => {
  it('brings the record back on the server and refreshes the lists', async () => {
    vi.mocked(restoreRecord).mockResolvedValue(undefined);
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await restoreTransaction(client, { id: 't4', userId: '900000001' });

    expect(restoreRecord).toHaveBeenCalledWith('t4');
    const keys = invalidate.mock.calls.map(([filters]) => JSON.stringify(filters?.queryKey));
    expect(keys).toContain(JSON.stringify(transactionKeys.recent('900000001')));
    expect(keys).toContain(JSON.stringify(transactionKeys.history('900000001')));
  });

  it('the deleted record is forgotten, and known again as it was once it is back — nothing reads it (FT-116)', async () => {
    vi.mocked(deleteRecord).mockResolvedValue(undefined);
    vi.mocked(restoreRecord).mockResolvedValue(undefined);
    client.setQueryData(transactionKeys.record('t4'), SAVED);

    await expect(deleteTransaction(client, { id: 't4', userId: '900000001' })).resolves.toBe('deleted');
    expect(client.getQueryData(transactionKeys.record('t4'))).toBeUndefined();

    await restoreTransaction(client, { id: 't4', userId: '900000001' });
    expect(client.getQueryData(transactionKeys.record('t4'))).toEqual(SAVED);
    expect(apiClient.get).not.toHaveBeenCalled();
  });

  it('a record nobody had read stays unknown after it is back', async () => {
    vi.mocked(deleteRecord).mockResolvedValue(undefined);
    vi.mocked(restoreRecord).mockResolvedValue(undefined);

    await deleteTransaction(client, { id: 't9', userId: '900000001' });
    await restoreTransaction(client, { id: 't9', userId: '900000001' });

    expect(client.getQueryData(transactionKeys.record('t9'))).toBeUndefined();
  });
});
