import express from 'express';
import http from 'http';
import { createTransactionRouter } from '../src/modules/transaction/presentation/controllers/transactionController';
import { DeleteTransactionUseCase, RestoreTransactionUseCase } from '../src/modules/transaction/application/deleteTransaction';
import { GetTransactionByIdUseCase } from '../src/modules/transaction/application/getTransactionById';
import { PeriodTotalsService } from '../src/modules/transaction/application/periodTotalsService';
import { errorHandler } from '../src/delivery/web/express/middleware/errorMiddleware';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { recordsOn } from './helpers/records';
import { listenOnLoopback } from './helpers/testServer';
import { todayDateOnly } from '../src/shared/domain/dates/dateOnly';

const unused = { execute: jest.fn() } as never;
// The default account opens today and counts records from its opening date on (FT-101), so a fixed
// date would drop out of the balance once that day is past.
const today = todayDateOnly();

describe('soft delete and restore of records (FT-105)', () => {
  let db: TestDatabase;
  let records: ReturnType<typeof recordsOn>;

  const migrated = prepareDatabaseOnce();

  beforeEach(async () => {
    db = await migrated.open();
    records = recordsOn(db.dataSource);
  });

  afterEach(async () => {
    await db.close();
  });

  async function record(amount: number, userId = 'user-1', date = today) {
    const created = await records.create.execute({ userId, amount, type: 'expense', category: 'Кафе', description: 'кофе', date });
    if (!created.success) throw created.error;
    return created.data;
  }

  const balance = async (userId = 'user-1') => (await records.book.summary(userId)).accounts[0].balanceMinor;

  it('a deleted record leaves every read and the balance; restoring brings it back', async () => {
    const kept = await record(10000);
    const gone = await record(25000);

    await records.repository.delete(gone);

    expect(await records.repository.findById(gone)).toBeNull();
    expect((await records.repository.findByUserId('user-1')).map(r => r.id)).toEqual([kept]);
    expect((await records.repository.getByUserIdAndDateRange('user-1', today, today)).map(r => r.id)).toEqual([kept]);
    expect(await balance()).toBe(-1000000);
    const totals = await new PeriodTotalsService().summarize('user-1', await records.repository.findByUserId('user-1'));
    expect(totals.expenseMinor).toBe(1_000_000);

    const deleted = await records.repository.findByIdIncludingDeleted(gone);
    expect(deleted?.deletedAt).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
    // A deleted record cannot be edited
    expect((await records.update.execute({ id: gone, amount: 1 })).success).toBe(false);

    expect(await records.repository.restore(gone)).toBe(true);
    const restored = await records.repository.findById(gone);
    expect(restored).toMatchObject({ id: gone, amountMinor: 2500000 });
    expect(restored?.deletedAt).toBeUndefined();
    expect((await records.repository.findByUserId('user-1')).map(r => r.id).sort()).toEqual([kept, gone].sort());
    expect(await balance()).toBe(-3500000);
  });

  it('a delete says whether it deleted the record: a record already deleted or unknown is not deleted again (#383)', async () => {
    const id = await record(25000);

    expect(await records.repository.delete(id)).toBe(true);
    const deletedAt = (await records.repository.findByIdIncludingDeleted(id))?.deletedAt;

    expect(await records.repository.delete(id)).toBe(false);
    expect((await records.repository.findByIdIncludingDeleted(id))?.deletedAt).toBe(deletedAt);
    expect(await records.repository.delete('unknown-id')).toBe(false);
  });

  it('a restore says whether it restored the record: a record not deleted or unknown is not touched (#383)', async () => {
    const id = await record(25000);
    await records.repository.delete(id);

    expect(await records.repository.restore(id)).toBe(true);
    expect((await records.repository.findById(id))?.deletedAt).toBeUndefined();

    expect(await records.repository.restore(id)).toBe(false);
    expect(await records.repository.restore('unknown-id')).toBe(false);
  });

  it('the record counter goes down on delete and up on restore, once', async () => {
    // An old record owned by a Telegram id: the counter resolves it to the owner's UUID. A placeholder like 'user-1'
    // is no UUID and no Telegram id, so the resolver refuses it (#224)
    const id = await record(25000, '131184740');
    const increment = jest.fn().mockResolvedValue(undefined);
    const decrement = jest.fn().mockResolvedValue(undefined);
    const subscriptions = {
      getIncrementUsageUseCase: () => ({ execute: increment }),
      getDecrementUsageUseCase: () => ({ execute: decrement }),
    } as never;
    const users = { getGetOrCreateUserUseCase: () => ({ execute: jest.fn().mockResolvedValue({ id: 'uuid-1' }) }) } as never;
    const remove = new DeleteTransactionUseCase(records.repository);
    const restore = new RestoreTransactionUseCase(records.repository);
    remove.setSubscriptionDependencies(subscriptions, users);
    restore.setSubscriptionDependencies(subscriptions, users);

    expect((await remove.execute({ id })).success).toBe(true);
    expect(decrement).toHaveBeenCalledWith({ userId: 'uuid-1', limitType: 'transactions' });

    const back = await restore.execute({ id });
    expect(back.success && back.data.id).toBe(id);
    expect((await restore.execute({ id })).success).toBe(true);
    expect(increment).toHaveBeenCalledTimes(1);

    const unknown = await restore.execute({ id: 'nope' });
    expect(!unknown.success && (unknown.error as { statusCode?: number }).statusCode).toBe(404);
  });

  it('deleting a record already deleted changes nothing and leaves the counter alone (#317)', async () => {
    const id = await record(25000, '131184740');
    const decrement = jest.fn().mockResolvedValue(undefined);
    const subscriptions = {
      getIncrementUsageUseCase: () => ({ execute: jest.fn() }),
      getDecrementUsageUseCase: () => ({ execute: decrement }),
    } as never;
    const users = { getGetOrCreateUserUseCase: () => ({ execute: jest.fn().mockResolvedValue({ id: 'uuid-1' }) }) } as never;
    const remove = new DeleteTransactionUseCase(records.repository);
    remove.setSubscriptionDependencies(subscriptions, users);
    const softDelete = jest.spyOn(records.repository, 'delete');

    expect((await remove.execute({ id })).success).toBe(true);
    const deletedAt = (await records.repository.findByIdIncludingDeleted(id))?.deletedAt;
    expect(deletedAt).toBeTruthy();

    expect((await remove.execute({ id })).success).toBe(true);

    expect(softDelete).toHaveBeenCalledTimes(1);
    expect((await records.repository.findByIdIncludingDeleted(id))?.deletedAt).toBe(deletedAt);
    expect(decrement).toHaveBeenCalledTimes(1);
    const unknown = await remove.execute({ id: 'nope' });
    expect(!unknown.success && (unknown.error as { statusCode?: number }).statusCode).toBe(404);
  });

  describe('DELETE /api/transactions/:id and POST /api/transactions/:id/restore', () => {
    let server: http.Server;
    let baseUrl: string;
    // Telegram user 131184740 is signed in through the local dev header and owns the records of 'owner-ft105'
    const users = {
      getGetUserUseCase: () => ({ execute: jest.fn().mockResolvedValue({ success: true, data: { id: 'owner-ft105' } }) }),
    } as never;

    beforeEach(async () => {
      const app = express();
      app.use(express.json());
      app.use('/api/transactions', createTransactionRouter(
        records.create, unused,
        new GetTransactionByIdUseCase(records.repository),
        new DeleteTransactionUseCase(records.repository),
        records.update, unused,
        undefined, users,
        new RestoreTransactionUseCase(records.repository)
      ));
      app.use(errorHandler);
      ({ server, baseUrl } = await listenOnLoopback(app));
    });

    afterEach(done => {
      server.close(done);
    });

    const call = async (method: string, url: string) => {
      const res = await fetch(`${baseUrl}${url}`, { method, headers: { 'Content-Type': 'application/json', 'X-Dev-User-Id': '131184740' } });
      return { status: res.status, body: await res.json() };
    };

    it('deletes softly, restores, and answers 404 for what is gone or unknown', async () => {
      const id = await record(25000, 'owner-ft105');

      const deleted = await call('DELETE', `/api/transactions/${id}`);
      expect(deleted.status).toBe(200);
      expect(deleted.body.data).toMatchObject({ id });
      expect((await call('GET', `/api/transactions/${id}`)).status).toBe(404);
      expect((await call('DELETE', `/api/transactions/${id}`)).status).toBe(404);

      const restored = await call('POST', `/api/transactions/${id}/restore`);
      expect(restored.status).toBe(200);
      expect(restored.body.data).toMatchObject({ id, amountMinor: 2500000, category: 'Кафе' });
      expect((await call('GET', `/api/transactions/${id}`)).status).toBe(200);

      expect((await call('POST', '/api/transactions/unknown-id/restore')).status).toBe(404);
    });
  });
});
