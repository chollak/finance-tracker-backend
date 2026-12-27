import { AccountModule } from '../src/modules/account/accountModule';
import { Account } from '../src/modules/account/domain/account';
import { StatementImportModule, commitSourcesFrom } from '../src/modules/statementImport/statementImportModule';
import { CommitStatementUseCase } from '../src/modules/statementImport/application/commitStatement';
import { createStatementRoutes } from '../src/modules/statementImport/presentation/statementController';
import { statementClientId } from '../src/modules/statementImport/domain/statementCommit';
import { reviewStatement } from '../src/modules/statementImport/domain/reviewStatement';
import { StatementOperation } from '../src/modules/statementImport/domain/statementOperation';
import { merchantKey } from '../src/modules/voiceProcessing/domain/lessonWords';
import { UserModule } from '../src/modules/user/userModule';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';
import { SqliteUserSettingsRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserSettingsRepository';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { recordsOn } from './helpers/records';
import { startTestServer, TestServer } from './helpers/testServer';

/**
 * #626: `POST /api/statements/commit` — what the user accepted of a statement is written in one action and once: a
 * second commit, two at once, or the same statement loaded again write nothing more; a failure in the middle writes
 * nothing; another user's account is a refusal. On a real SQLite file: the commit has a connection of its own.
 */

const OPENED = '2026-10-01';
const sum = (value: number) => value * 100;

describe('statement commit (#626)', () => {
  const migrated = prepareDatabaseOnce();
  let db: TestDatabase;
  let records: ReturnType<typeof recordsOn>;
  let accounts: AccountModule;
  let module: StatementImportModule;
  let commit: CommitStatementUseCase;

  beforeEach(async () => {
    db = await migrated.open();
    records = recordsOn(db.dataSource);
    accounts = new AccountModule(records.accountRepository, undefined, records.moveRepository);
    module = StatementImportModule.create({ commit: commitSourcesFrom(records.create, accounts.getBook(), userId => accounts.movesOfUser(userId)) }, db.dataSource);
    commit = module.getCommitStatementUseCase()!;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await module.close();
    await db.close();
  });

  async function card(userId = 'user-1'): Promise<Account> {
    const [first] = await accounts.getBook().listForUser(userId);
    await db.dataSource.query(`UPDATE accounts SET opening_date = ? WHERE id = ?`, [OPENED, first.id]);
    return { ...first, openingDate: OPENED };
  }

  async function account(name: string, kind: 'cash' | 'card', options: { currency?: 'UZS' | 'USD'; userId?: string } = {}) {
    const created = await accounts.getCreateAccountUseCase().execute({
      userId: options.userId ?? 'user-1', body: { name, kind, currency: options.currency ?? 'UZS', openingBalanceMinor: 0, openingDate: OPENED },
    });
    if (!created.success) throw created.error;
    return created.data;
  }

  async function category(presetKey: string, userId = 'user-1'): Promise<string> {
    return (await records.catalog.listForUser(userId)).find(candidate => candidate.presetKey === presetKey)!.id;
  }

  const count = async (table: string) => Number((await db.dataSource.query(`SELECT COUNT(*) AS n FROM "${table}"`))[0].n);

  /** A statement of a fortnight in small: two purchases, a refund, a transfer between own cards, a cash withdrawal. */
  async function statement() {
    const tbc = await card();
    const humo = await account('Humo', 'card');
    const cash = await account('Наличные', 'cash');
    const cafe = await category('cafe');
    const refund = await category('refund');
    const body = {
      records: [
        { externalId: 'tbc:4000000001', type: 'expense', amountMinor: sum(17000), accountId: tbc.id, categoryId: cafe, occurredAt: '2026-11-08T10:00:00+05:00', merchant: 'DEMO METRO' },
        { externalId: 'payme:0123456789abcdef0123:1', type: 'expense', amountMinor: sum(40000), accountId: humo.id, categoryId: cafe, occurredAt: '2026-11-09T10:00:00+05:00', merchant: 'DEMO CAFE', note: 'обед' },
        { externalId: 'tbc:4000000002', type: 'income', amountMinor: sum(5000), accountId: tbc.id, categoryId: refund, occurredAt: '2026-11-10T10:00:00+05:00' },
      ],
      moves: [
        { externalIds: ['tbc:4000000003', 'payme:aaaaaaaaaaaaaaaaaaaa:1'], fromAccountId: tbc.id, toAccountId: humo.id, amountMinor: sum(500000), occurredAt: '2026-11-11T10:00:00+05:00' },
        { externalIds: ['tbc:4000000004'], fromAccountId: tbc.id, toAccountId: cash.id, amountMinor: sum(100000), occurredAt: '2026-11-12T10:00:00+05:00', note: 'банкомат' },
      ],
    };
    return { body, tbc, humo, cash };
  }

  it('writes the records and moves, links every operation, and answers what the screen «готово» shows', async () => {
    const { body, tbc, humo, cash } = await statement();

    const result = await commit.execute({ userId: 'user-1', body });

    if (!result.success) throw result.error;
    expect(result.data.written).toEqual({ records: 3, moves: 2 });
    expect(result.data.summary).toEqual({
      expense: { count: 2, amountMinor: sum(57000) },
      income: { count: 1, amountMinor: sum(5000) },
      moves: { count: 2, amountMinor: sum(600000) },
    });
    // Exactly the declared fields: not the owner, the opening balance or the order of the account
    expect(result.data.accounts).toEqual([
      { id: tbc.id, name: 'Карта', currency: 'UZS', balanceMinor: sum(-17000 + 5000 - 500000 - 100000), earlierAdjustments: [] },
      { id: humo.id, name: 'Humo', currency: 'UZS', balanceMinor: sum(-40000 + 500000), earlierAdjustments: [] },
      { id: cash.id, name: 'Наличные', currency: 'UZS', balanceMinor: sum(100000), earlierAdjustments: [] },
    ]);

    const written = await records.repository.findByUserId('user-1');
    expect(written).toHaveLength(3);
    const metro = written.find(record => record.merchant === 'DEMO METRO')!;
    expect(metro).toMatchObject({
      source: 'statement', clientId: 'stmt-tbc-4000000001', type: 'expense', amountMinor: sum(17000), currency: 'UZS',
      date: '2026-11-08', description: 'DEMO METRO', accountId: tbc.id, category: 'Кафе', needsReview: false,
    });
    expect(written.find(record => record.merchant === 'DEMO CAFE')).toMatchObject({ clientId: 'stmt-payme-0123456789abcdef0123-1', description: 'обед' });
    expect(result.data.records.map(item => [item.externalId, item.kind, item.repeat])).toEqual([
      ['tbc:4000000001', 'record', false], ['payme:0123456789abcdef0123:1', 'record', false], ['tbc:4000000002', 'record', false],
    ]);
    expect(result.data.records[0].id).toBe(metro.id);

    const moves = await records.moveRepository.findByUserId('user-1');
    expect(moves.map(move => [move.kind, move.fromAccountId, move.toAccountId, move.toAmountMinor, move.note])).toEqual([
      ['transfer', tbc.id, humo.id, sum(500000), null],
      ['transfer', tbc.id, cash.id, sum(100000), 'банкомат'],
    ]);
    // Both operations of the pair name the one move
    const ledger = await module.getImportLedger().findImported('user-1', ['tbc:4000000003', 'payme:aaaaaaaaaaaaaaaaaaaa:1', 'tbc:4000000001', 'tbc:9999999999']);
    expect(ledger.get('tbc:4000000003')).toEqual({ kind: 'move', targetId: moves[0].id });
    expect(ledger.get('payme:aaaaaaaaaaaaaaaaaaaa:1')).toEqual({ kind: 'move', targetId: moves[0].id });
    expect(ledger.get('tbc:4000000001')).toEqual({ kind: 'record', targetId: metro.id });
    expect(ledger.has('tbc:9999999999')).toBe(false);
    expect(await count('statement_imports')).toBe(6);
    // Another user's ledger is their own
    expect((await module.getImportLedger().findImported('user-2', ['tbc:4000000001'])).size).toBe(0);
  });

  it('a purchase Payme moved to the night of its posting is written once, load after load (#990)', async () => {
    const tbc = await card();
    const cafe = await category('cafe');
    const row = (id: string, occurredAt: string, merchant = 'DEMO CAFE'): StatementOperation => ({
      source: 'payme', externalId: `payme:${id.repeat(20)}:1`, cardLast4: '0001', occurredAt, amountMinor: sum(17000), currency: 'UZS',
      direction: 'debit', kind: 'purchase', merchant, pending: false, status: 'completed', statusLabel: '',
    });
    /** Review and «Записать», as the app does: new rows as records, «уже есть» as matched pairs. */
    const load = async (operations: StatementOperation[]) => {
      const ledger = module.getImportLedger();
      const review = reviewStatement({ operations, cards: [{ cardLast4: '0001', accountId: tbc.id }] }, {
        accounts: await accounts.getBook().listForUser('user-1'), records: await records.repository.findByUserId('user-1'), moves: [],
        categories: await records.catalog.listForUser('user-1'), learnedMerchants: new Map([[merchantKey('DEMO CAFE'), 'cafe']]),
        links: await ledger.findImported('user-1', operations.map(operation => operation.externalId)),
        linkedOperations: await ledger.linkedRecordOperations!('user-1'),
      });
      const by = review.already.map(item => item.match.by);
      // Nothing to write: the app only closes
      if (review.new.length === 0 && by.every(found => found === 'external_id')) return { written: 0, by };
      const result = await commit.execute({ userId: 'user-1', body: {
        records: review.new.map(({ operation }) => ({
          externalId: operation.externalId, type: 'expense', amountMinor: operation.amountMinor, accountId: tbc.id, categoryId: cafe,
          occurredAt: operation.occurredAt, merchant: operation.merchant,
        })),
        moves: [],
        matched: review.already.filter(item => item.match.by !== 'external_id')
          .map(({ operation, match }) => ({ externalId: operation.externalId, kind: match.kind, targetId: match.id })),
      } });
      if (!result.success) throw result.error;
      return { written: review.new.length, by };
    };
    const first = row('a', '2026-11-08T10:00:00+05:00');
    const paid = row('b', '2026-11-10T14:00:00+05:00');
    const posted = row('c', '2026-11-13T00:20:00+05:00');

    expect(await load([first, paid])).toEqual({ written: 2, by: [] });
    expect(await load([first, posted])).toEqual({ written: 0, by: ['external_id', 'day'] });
    expect(await load([first, posted])).toEqual({ written: 0, by: ['external_id', 'external_id'] });
    // An equal purchase of the next days is another one
    expect(await load([first, posted, row('d', '2026-11-14T00:20:00+05:00')])).toEqual({ written: 1, by: ['external_id', 'external_id'] });
    expect(await count('transactions')).toBe(3);
  });

  it('a second commit of the same writes nothing and answers the same items as repeats', async () => {
    const { body } = await statement();
    const first = await commit.execute({ userId: 'user-1', body });
    if (!first.success) throw first.error;

    const second = await commit.execute({ userId: 'user-1', body });

    if (!second.success) throw second.error;
    expect(second.data.written).toEqual({ records: 0, moves: 0 });
    expect(second.data.records.map(item => [item.id, item.repeat])).toEqual(first.data.records.map(item => [item.id, true]));
    expect(second.data.moves.map(item => [item.id, item.repeat])).toEqual(first.data.moves.map(item => [item.id, true]));
    expect(second.data.summary).toEqual(first.data.summary);
    expect(second.data.accounts).toEqual(first.data.accounts);
    expect(await count('transactions')).toBe(3);
    expect(await count('account_moves')).toBe(2);
    expect(await count('statement_imports')).toBe(6);
  });

  it('two commits at once — a double tap — write one record and one move', async () => {
    const { body } = await statement();

    const results = await Promise.all([commit.execute({ userId: 'user-1', body }), commit.execute({ userId: 'user-1', body })]);

    expect(results.every(result => result.success)).toBe(true);
    expect(await count('transactions')).toBe(3);
    expect(await count('account_moves')).toBe(2);
    const written = results.map(result => (result.success ? result.data.written : null));
    expect(written).toContainEqual({ records: 3, moves: 2 });
    expect(written).toContainEqual({ records: 0, moves: 0 });
  });

  it('two connections at once, as two processes would, still write once', async () => {
    const { body } = await statement();
    const other = StatementImportModule.create({ commit: commitSourcesFrom(records.create, accounts.getBook(), userId => accounts.movesOfUser(userId)) }, db.dataSource);
    try {
      const results = await Promise.all([commit.execute({ userId: 'user-1', body }), other.getCommitStatementUseCase()!.execute({ userId: 'user-1', body })]);
      expect(results.every(result => result.success)).toBe(true);
      expect(await count('transactions')).toBe(3);
      expect(await count('account_moves')).toBe(2);
    } finally {
      await other.close();
    }
  });

  it('a statement loaded again with one more operation writes only the new one', async () => {
    const { body, tbc } = await statement();
    await commit.execute({ userId: 'user-1', body });
    const cafe = await category('cafe');
    const longer = {
      ...body,
      records: [...body.records, { externalId: 'tbc:4000000005', type: 'expense', amountMinor: sum(9000), accountId: tbc.id, categoryId: cafe, occurredAt: '2026-11-13T10:00:00+05:00' }],
    };

    const result = await commit.execute({ userId: 'user-1', body: longer });

    if (!result.success) throw result.error;
    expect(result.data.written).toEqual({ records: 1, moves: 0 });
    expect(result.data.records.map(item => item.repeat)).toEqual([true, true, true, false]);
    expect(await count('transactions')).toBe(4);
  });

  it('a move is written once: its pair sent later, or only one of its operations, is the same move', async () => {
    const tbc = await card();
    const humo = await account('Humo', 'card');
    const first = await commit.execute({
      userId: 'user-1',
      body: { moves: [{ externalIds: ['tbc:4000000003'], fromAccountId: tbc.id, toAccountId: humo.id, amountMinor: sum(500000), occurredAt: '2026-11-11T10:00:00+05:00' }] },
    });
    if (!first.success) throw first.error;

    const paired = await commit.execute({
      userId: 'user-1',
      body: { moves: [{ externalIds: ['tbc:4000000003', 'payme:aaaaaaaaaaaaaaaaaaaa:1'], fromAccountId: tbc.id, toAccountId: humo.id, amountMinor: sum(500000), occurredAt: '2026-11-11T10:00:00+05:00' }] },
    });

    if (!paired.success) throw paired.error;
    expect(paired.data.moves).toEqual([{ externalIds: ['tbc:4000000003', 'payme:aaaaaaaaaaaaaaaaaaaa:1'], kind: 'move', id: first.data.moves[0].id, repeat: true }]);
    expect(await count('account_moves')).toBe(1);
    // The other operation of the pair is now known as written too
    const ledger = await module.getImportLedger().findImported('user-1', ['payme:aaaaaaaaaaaaaaaaaaaa:1']);
    expect(ledger.get('payme:aaaaaaaaaaaaaaaaaaaa:1')).toEqual({ kind: 'move', targetId: first.data.moves[0].id });
  });

  it('a pair of own cards a тийин apart (#643) is one move of the debit\'s amount, and both operations are linked to it', async () => {
    const tbc = await card();
    const humo = await account('Humo', 'card');
    const debit = {
      source: 'payme' as const, externalId: 'payme:aaaaaaaaaaaaaaaaaaaa:1', cardLast4: '0937', occurredAt: '2026-11-11T10:00:00+05:00',
      amountMinor: sum(500000) + 7, currency: 'UZS', direction: 'debit' as const, kind: 'own_transfer' as const, merchant: '',
      pending: false, status: 'completed' as const, statusLabel: '',
    };
    const credit = { ...debit, source: 'tbc' as const, externalId: 'tbc:4000000003', cardLast4: '4821', direction: 'credit' as const, amountMinor: sum(500000) + 6, occurredAt: '2026-11-11T10:01:00+05:00' };
    const review = reviewStatement(
      { operations: [credit, debit], cards: [{ cardLast4: '0937', accountId: tbc.id }, { cardLast4: '4821', accountId: humo.id }] },
      { accounts: await accounts.getBook().listForUser('user-1'), records: [], moves: [], categories: [], learnedMerchants: new Map(), links: new Map() }
    );
    expect(review.ask).toEqual([]);
    const [transfer] = review.transfer;

    const result = await commit.execute({
      userId: 'user-1',
      body: { moves: [{ externalIds: transfer.operations.map(operation => operation.externalId), fromAccountId: transfer.fromAccountId, toAccountId: transfer.toAccountId, amountMinor: transfer.amountMinor, occurredAt: transfer.occurredAt }] },
    });

    if (!result.success) throw result.error;
    const [written] = await records.moveRepository.findByUserId('user-1');
    expect([written.fromAccountId, written.toAccountId, written.fromAmountMinor, written.toAmountMinor]).toEqual([tbc.id, humo.id, sum(500000) + 7, sum(500000) + 7]);
    const ledger = await module.getImportLedger().findImported('user-1', [debit.externalId, credit.externalId]);
    expect([...ledger.values()]).toEqual([{ kind: 'move', targetId: written.id }, { kind: 'move', targetId: written.id }]);
  });

  it('a failure in the middle writes nothing: no record, no move, no link', async () => {
    const { body } = await statement();
    // The moves come after the records in the transaction: the database refuses them
    await db.dataSource.query(`CREATE TRIGGER "test_refuse_moves" BEFORE INSERT ON "account_moves" BEGIN SELECT RAISE(ABORT, 'refused'); END`);

    const failed = await commit.execute({ userId: 'user-1', body });

    expect(failed.success).toBe(false);
    expect(!failed.success && failed.error).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(await count('transactions')).toBe(0);
    expect(await count('account_moves')).toBe(0);
    expect(await count('statement_imports')).toBe(0);

    // Sent again once the database takes it: all of it is written
    await db.dataSource.query(`DROP TRIGGER "test_refuse_moves"`);
    const retried = await commit.execute({ userId: 'user-1', body });
    expect(retried.success && retried.data.written).toEqual({ records: 3, moves: 2 });
  });

  it('a failed link insert takes the records back too', async () => {
    const { body } = await statement();
    await db.dataSource.query(`CREATE TRIGGER "test_refuse_links" BEFORE INSERT ON "statement_imports" BEGIN SELECT RAISE(ABORT, 'refused'); END`);

    const failed = await commit.execute({ userId: 'user-1', body });

    expect(failed.success).toBe(false);
    expect(await count('transactions')).toBe(0);
    expect(await count('account_moves')).toBe(0);

    // The failed commit was rolled back, not left open on the commit's connection: the next one writes it all —
    // inside a transaction left open its BEGIN would fail, and what it wrote would never reach the file
    await db.dataSource.query(`DROP TRIGGER "test_refuse_links"`);
    const retried = await commit.execute({ userId: 'user-1', body });
    expect(retried.success && retried.data.written).toEqual({ records: 3, moves: 2 });
    expect(await count('transactions')).toBe(3);
    expect(await count('statement_imports')).toBe(6);
  });

  it('a record on the opening day of an account counts in its balance only after the opening balance was entered (FT-163)', async () => {
    const cafe = await category('cafe');
    const opened = await account('Узкард', 'card');
    const older = await account('Наличные', 'cash');
    // The first launch entered 1 000 000 on 2026-11-08 at 14:00 in Tashkent: what the bank did that morning is in it
    await db.dataSource.query(
      `UPDATE accounts SET opening_balance_minor = ?, opening_date = '2026-11-08', opening_at = '2026-11-08T09:00:00.000Z' WHERE id = ?`,
      [sum(1000000), opened.id]
    );
    const coffee = (externalId: string, occurredAt: string) =>
      ({ externalId, type: 'expense', amountMinor: sum(20000), accountId: opened.id, categoryId: cafe, occurredAt });
    const balance = async (id: string) => (await accounts.getBook().summary('user-1')).accounts.find(a => a.id === id)!.balanceMinor;

    const morning = await commit.execute({ userId: 'user-1', body: { records: [coffee('tbc:4000000001', '2026-11-08T08:30:00+05:00')] } });

    if (!morning.success) throw morning.error;
    expect(await balance(opened.id)).toBe(sum(1000000));
    expect(morning.data.accounts).toEqual([{ id: opened.id, name: 'Узкард', currency: 'UZS', balanceMinor: sum(1000000), earlierAdjustments: [] }]);
    // The record keeps the moment of the bank as its own: the one rule of FT-163 decides, as for every record
    const [stored] = await db.dataSource.query(`SELECT createdAt AS created_at FROM transactions WHERE client_id = 'stmt-tbc-4000000001'`);
    expect(new Date(`${stored.created_at.replace(' ', 'T')}Z`).toISOString()).toBe('2026-11-08T03:30:00.000Z');

    // The same day after the opening balance: counted
    await commit.execute({ userId: 'user-1', body: { records: [coffee('tbc:4000000002', '2026-11-08T15:00:00+05:00')] } });
    expect(await balance(opened.id)).toBe(sum(980000));

    // A move that morning left the card before its balance was entered: it counts only on the account opened before
    await commit.execute({
      userId: 'user-1',
      body: { moves: [{ externalIds: ['tbc:4000000003'], fromAccountId: opened.id, toAccountId: older.id, amountMinor: sum(100000), occurredAt: '2026-11-08T09:00:00+05:00' }] },
    });
    expect(await balance(opened.id)).toBe(sum(980000));
    expect(await balance(older.id)).toBe(sum(100000));
  });

  it('the day of a record is the day in Tashkent of its moment', async () => {
    const tbc = await card();
    const cafe = await category('cafe');
    const result = await commit.execute({
      userId: 'user-1',
      body: { records: [{ externalId: 'tbc:4000000001', type: 'expense', amountMinor: 100, accountId: tbc.id, categoryId: cafe, occurredAt: '2026-11-08T20:30:00Z' }] },
    });
    expect(result.success).toBe(true);
    expect((await records.repository.findByUserId('user-1'))[0].date).toBe('2026-11-09');
  });

  it('a pair one operation of which was taken as a record is a conflict: 409, nothing linked, no move', async () => {
    const { body, tbc, humo } = await statement();
    const cafe = await category('cafe');
    // The TBC statement first: its debit taken as an expense
    await commit.execute({
      userId: 'user-1',
      body: { records: [{ externalId: 'tbc:4000000003', type: 'expense', amountMinor: sum(500000), accountId: tbc.id, categoryId: cafe, occurredAt: '2026-11-11T10:00:00+05:00' }] },
    });

    // Then Payme: the same debit with its credit as a move
    const pair = await commit.execute({ userId: 'user-1', body: { records: [body.records[0]], moves: [body.moves[0]] } });

    expect(pair.success).toBe(false);
    expect(!pair.success && pair.error).toMatchObject({
      code: 'CONFLICT', statusCode: 409, context: { reason: 'taken_as_record', externalId: 'tbc:4000000003' },
    });
    expect(await count('account_moves')).toBe(0);
    expect(await count('transactions')).toBe(1);
    expect((await module.getImportLedger().findImported('user-1', ['payme:aaaaaaaaaaaaaaaaaaaa:1'])).size).toBe(0);

    // The other way round: an operation taken into a move cannot become a record
    const moved = await commit.execute({ userId: 'user-1', body: { moves: [body.moves[1]] } });
    expect(moved.success).toBe(true);
    const asRecord = await commit.execute({
      userId: 'user-1',
      body: { records: [{ ...body.records[0], externalId: 'tbc:4000000004', accountId: humo.id }] },
    });
    expect(!asRecord.success && asRecord.error).toMatchObject({ code: 'CONFLICT', context: { reason: 'taken_as_move', externalId: 'tbc:4000000004' } });
  });

  it('a pair whose operations went into two different moves is a conflict too', async () => {
    const { body } = await statement();
    const [debit, credit] = body.moves[0].externalIds;
    await commit.execute({ userId: 'user-1', body: { moves: [{ ...body.moves[0], externalIds: [debit] }] } });
    await commit.execute({ userId: 'user-1', body: { moves: [{ ...body.moves[0], externalIds: [credit] }] } });

    const pair = await commit.execute({ userId: 'user-1', body: { moves: [body.moves[0]] } });

    expect(!pair.success && pair.error).toMatchObject({ code: 'CONFLICT', context: { reason: 'in_two_moves', externalId: credit } });
    expect(await count('account_moves')).toBe(2);
  });

  it('takes a hidden category the user picked, as an edit of a record does', async () => {
    const { body } = await statement();
    const cafe = body.records[0].categoryId;
    await db.dataSource.query(`UPDATE categories SET is_hidden = 1 WHERE id = ?`, [cafe]);

    const result = await commit.execute({ userId: 'user-1', body: { records: [body.records[0]] } });

    expect(result.success).toBe(true);
    expect((await records.repository.findByUserId('user-1'))[0].categoryId).toBe(cafe);
  });

  it('refuses another user\'s account or category, and writes nothing of the commit', async () => {
    const { body } = await statement();
    const theirs = await account('Чужая', 'card', { userId: 'user-2' });
    const theirCategory = await category('cafe', 'user-2');

    const record = await commit.execute({ userId: 'user-1', body: { ...body, records: [...body.records, { ...body.records[0], externalId: 'tbc:4000000009', accountId: theirs.id }] } });
    const move = await commit.execute({ userId: 'user-1', body: { ...body, moves: [{ ...body.moves[1], toAccountId: theirs.id }] } });
    const categoryOfTheirs = await commit.execute({ userId: 'user-1', body: { records: [{ ...body.records[0], categoryId: theirCategory }] } });

    for (const refused of [record, move, categoryOfTheirs]) {
      expect(refused.success).toBe(false);
      expect(!refused.success && refused.error).toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(await count('transactions')).toBe(0);
    expect(await count('account_moves')).toBe(0);
    expect(await count('statement_imports')).toBe(0);
  });

  it('refuses a dollar account and a move dated before an account was opened', async () => {
    const { body } = await statement();
    const dollars = await account('Доллары', 'cash', { currency: 'USD' });

    const toDollars = await commit.execute({ userId: 'user-1', body: { records: [{ ...body.records[0], accountId: dollars.id }] } });
    const moveToDollars = await commit.execute({ userId: 'user-1', body: { moves: [{ ...body.moves[0], toAccountId: dollars.id }] } });
    const early = await commit.execute({ userId: 'user-1', body: { moves: [{ ...body.moves[0], occurredAt: '2026-09-30T10:00:00+05:00' }] } });

    for (const refused of [toDollars, moveToDollars, early]) {
      expect(refused.success).toBe(false);
      expect(!refused.success && refused.error).toMatchObject({ code: 'VALIDATION_ERROR' });
    }
    expect(await count('transactions')).toBe(0);
    expect(await count('account_moves')).toBe(0);
  });

  it('writes a move to a hidden account: a deposit hidden from the home screen still takes the money (#974)', async () => {
    const { body, humo } = await statement();
    await db.dataSource.query(`UPDATE accounts SET is_hidden = 1 WHERE id = ?`, [humo.id]);

    const result = await commit.execute({ userId: 'user-1', body: { moves: [body.moves[0]] } });

    expect(result.success).toBe(true);
    expect(await count('account_moves')).toBe(1);
  });

  it('names the adjustments written after an operation it writes now: the balance typed then already held it (#976)', async () => {
    const { body, tbc, humo } = await statement();
    const adjustment = (id: string, accountId: string, createdAt: string, amountMinor: number) => records.moveRepository.create({
      id, userId: 'user-1', kind: 'adjustment', fromAccountId: null, toAccountId: accountId, fromAmountMinor: null,
      toAmountMinor: amountMinor, dealRateMinor: null, cbuRateMinor: null, date: createdAt.slice(0, 10), note: null,
      createdAt: new Date(createdAt), deletedAt: null,
    });
    // After the metro of the 8th — counted twice now; before it — not; another account's; a deleted one
    await adjustment('adj-after', tbc.id, '2026-11-08T20:00:00.000Z', sum(-17000));
    await adjustment('adj-later', tbc.id, '2026-11-13T08:00:00.000Z', sum(500));
    await adjustment('adj-before', tbc.id, '2026-11-07T20:00:00.000Z', sum(-300));
    await adjustment('adj-humo-before', humo.id, '2026-11-09T01:00:00.000Z', sum(100));
    const deleted = await adjustment('adj-deleted', tbc.id, '2026-11-09T20:00:00.000Z', sum(-1));
    await records.moveRepository.setDeletedAt(deleted.id, new Date());

    const first = await commit.execute({ userId: 'user-1', body });
    const again = await commit.execute({ userId: 'user-1', body });

    if (!first.success) throw first.error;
    const byId = new Map(first.data.accounts.map(account => [account.id, account.earlierAdjustments]));
    expect(byId.get(tbc.id)).toEqual([
      { id: 'adj-later', date: '2026-11-13', amountMinor: sum(500), createdAt: '2026-11-13T08:00:00.000Z' },
      { id: 'adj-after', date: '2026-11-08', amountMinor: sum(-17000), createdAt: '2026-11-08T20:00:00.000Z' },
    ]);
    // Humo's first operation is the purchase of the 9th at 05:00 UTC: its adjustment of 01:00 came before it
    expect(byId.get(humo.id)).toEqual([]);
    // Sent again: nothing written now, nothing counted twice by it
    if (!again.success) throw again.error;
    expect(again.data.accounts.every(account => account.earlierAdjustments.length === 0)).toBe(true);
  });

  it('refuses a body that is not a commit before looking anything up', async () => {
    const { body } = await statement();
    const cases: unknown[] = [
      null,
      {},
      { records: [], moves: [] },
      { records: [{ ...body.records[0], externalId: 'stmt-tbc-1' }] },
      { records: [{ ...body.records[0], amountMinor: 0 }] },
      { records: [{ ...body.records[0], type: 'transfer' }] },
      { records: [{ ...body.records[0], occurredAt: '2026-11-31T10:00:00+05:00' }] },
      { records: [{ ...body.records[0], occurredAt: '2026-11-08' }] },
      { records: [{ ...body.records[0], occurredAt: '2026-11-08T10:00:00' }] },
      { moves: [{ ...body.moves[0], occurredAt: undefined }] },
      { records: [body.records[0], body.records[0]] },
      { records: [body.records[0]], moves: [{ ...body.moves[1], externalIds: ['tbc:4000000001'] }] },
      { moves: [{ ...body.moves[0], externalIds: [] }] },
      { moves: [{ ...body.moves[0], toAccountId: body.moves[0].fromAccountId }] },
      { records: Array.from({ length: 2001 }, (_, index) => ({ ...body.records[0], externalId: `tbc:${5000000000 + index}` })) },
    ];
    for (const refused of cases) {
      const result = await commit.execute({ userId: 'user-1', body: refused });
      expect(result.success).toBe(false);
      expect(!result.success && result.error).toMatchObject({ code: 'VALIDATION_ERROR' });
    }
    expect(await count('transactions')).toBe(0);
  });

  it('a record already there by its clientId alone is a repeat, and gets its link', async () => {
    const { body } = await statement();
    const earlier = await records.create.execute({
      userId: 'user-1', accountId: body.records[0].accountId, amount: 170, type: 'expense', category: 'Кафе', description: 'метро',
      date: '2026-11-08', clientId: statementClientId('tbc:4000000001'),
    });
    if (!earlier.success) throw earlier.error;

    const result = await commit.execute({ userId: 'user-1', body: { records: [body.records[0]] } });

    expect(result.success && result.data.records).toEqual([{ externalId: 'tbc:4000000001', kind: 'record', id: earlier.data, repeat: true }]);
    expect(await count('transactions')).toBe(1);
    expect((await module.getImportLedger().findImported('user-1', ['tbc:4000000001'])).get('tbc:4000000001')).toEqual({ kind: 'record', targetId: earlier.data });
  });

  it('links the «уже есть» pairs the user accepted (#919), so the record closes no purchase of the next day', async () => {
    const tbc = await card();
    await card('user-2');
    const metro = { userId: 'user-1', accountId: tbc.id, amount: 2500, type: 'expense' as const, category: 'Транспорт', description: 'Проезд', date: '2026-11-08' };
    const paid = await records.create.execute({ ...metro, merchant: 'Проезд' });
    const stranger = await records.create.execute({ ...metro, userId: 'user-2', accountId: (await card('user-2')).id });
    if (!paid.success || !stranger.success) throw new Error('not written');

    const result = await commit.execute({
      userId: 'user-1',
      body: { matched: [
        { externalId: 'tbc:4000000020', kind: 'record', targetId: paid.data },
        { externalId: 'tbc:4000000021', kind: 'record', targetId: stranger.data },
      ] },
    });

    if (!result.success) throw result.error;
    expect(result.data.written).toEqual({ records: 0, moves: 0 });
    const links = await module.getImportLedger().findImported('user-1', ['tbc:4000000020', 'tbc:4000000021']);
    expect([...links]).toEqual([['tbc:4000000020', { kind: 'record', targetId: paid.data }]]);

    // The next statement: the same fare a day later is new, not the yesterday's record by its posting (#645)
    const nextDay = {
      source: 'tbc' as const, externalId: 'tbc:4000000022', cardLast4: '4821', occurredAt: '2026-11-09T08:00:00+05:00',
      amountMinor: sum(2500), currency: 'UZS', direction: 'debit' as const, kind: 'purchase' as const, merchant: 'METRO',
      pending: false, status: 'completed' as const, statusLabel: '',
    };
    const data = {
      accounts: await accounts.getBook().listForUser('user-1'), records: await records.repository.findByUserId('user-1'), moves: [],
      categories: await records.catalog.listForUser('user-1'), learnedMerchants: new Map<string, string>(),
    };
    const request = { operations: [nextDay], cards: [{ cardLast4: '4821', accountId: tbc.id }] };
    expect(reviewStatement(request, { ...data, links: new Map() }).already).toHaveLength(1);
    expect(reviewStatement(request, { ...data, links }).already).toEqual([]);
  });

  describe('a fare the phone chose (#982)', () => {
    /** An Apple Pay «Проезд» the phone wrote with the fare of the settings, at `at` (UTC). */
    async function guessedFare(accountId: string, at: string, extra: { merchant?: string } = {}) {
      const written = await records.create.execute({
        userId: 'user-1', accountId, amount: 2500, type: 'expense', category: 'Транспорт', description: 'Проезд',
        merchant: extra.merchant ?? 'Проезд', date: at.slice(0, 10), needsReview: true,
      });
      if (!written.success) throw written.error;
      await db.dataSource.query(`UPDATE transactions SET source = 'apple_pay', "createdAt" = ? WHERE id = ?`, [at.replace('T', ' ').replace('Z', ''), written.data]);
      return written.data;
    }
    const shop = (accountId: string, categoryId: string, occurredAt: string, externalId = 'tbc:4000000030') => ({
      externalId, type: 'expense', amountMinor: sum(31000), accountId, categoryId, occurredAt, merchant: 'YTT DEMO SHOP',
    });

    it('becomes the bank\'s purchase of that moment: one record of 31 000, linked, out of «Проверить»', async () => {
      const tbc = await card();
      const fare = await guessedFare(tbc.id, '2026-12-15T11:46:28Z');
      const shopping = await category('shopping');

      const result = await commit.execute({ userId: 'user-1', body: { records: [shop(tbc.id, shopping, '2026-12-15T16:45:00+05:00')] } });

      if (!result.success) throw result.error;
      expect(result.data.records).toEqual([{ externalId: 'tbc:4000000030', kind: 'record', id: fare, repeat: false }]);
      expect(result.data.written.records).toBe(1);
      const all = await records.repository.findByUserId('user-1');
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({
        id: fare, amountMinor: sum(31000), merchant: 'YTT DEMO SHOP', categoryId: shopping, needsReview: false, source: 'apple_pay',
      });
      expect(result.data.accounts[0].balanceMinor).toBe(sum(-31000));
      expect((await module.getImportLedger().findImported('user-1', ['tbc:4000000030'])).get('tbc:4000000030')).toEqual({ kind: 'record', targetId: fare });

      const again = await commit.execute({ userId: 'user-1', body: { records: [shop(tbc.id, shopping, '2026-12-15T16:45:00+05:00')] } });
      expect(again.success && again.data.records[0]).toEqual({ externalId: 'tbc:4000000030', kind: 'record', id: fare, repeat: true });
      expect(await count('transactions')).toBe(1);
    });

    it('stays as it is past ten minutes, on another account, with a merchant from Wallet, or matched as «уже есть»', async () => {
      const tbc = await card();
      const humo = await account('Humo', 'card');
      const shopping = await category('shopping');
      const later = await guessedFare(tbc.id, '2026-12-15T12:00:00Z');
      const otherCard = await guessedFare(humo.id, '2026-12-15T11:46:00Z');
      const walletSaid = await guessedFare(tbc.id, '2026-12-15T11:45:30Z', { merchant: 'Ooo Avtomatlashtirilgan T' });
      const accepted = await guessedFare(tbc.id, '2026-12-15T11:44:00Z');

      const result = await commit.execute({ userId: 'user-1', body: {
        records: [shop(tbc.id, shopping, '2026-12-15T16:45:00+05:00')],
        matched: [{ externalId: 'tbc:4000000031', kind: 'record', targetId: accepted }],
      } });

      if (!result.success) throw result.error;
      expect([later, otherCard, walletSaid, accepted]).not.toContain(result.data.records[0].id);
      expect(await count('transactions')).toBe(5);
      const fares = (await records.repository.findByUserId('user-1')).filter(record => record.id !== result.data.records[0].id);
      expect(fares.every(record => record.amountMinor === sum(2500))).toBe(true);
    });

    it('a payment written with 0 (#986), any merchant, is filled in by the bank\'s row of that moment', async () => {
      const tbc = await card();
      const pending = await guessedFare(tbc.id, '2026-12-17T07:35:57Z', { merchant: 'ZARA' });
      await db.dataSource.query(`UPDATE transactions SET amount_minor = 0, description = 'Apple Pay не прислал сумму · 12:35' WHERE id = ?`, [pending]);
      const shopping = await category('shopping');

      const result = await commit.execute({ userId: 'user-1', body: { records: [shop(tbc.id, shopping, '2026-12-17T12:33:50+05:00')] } });

      if (!result.success) throw result.error;
      expect(result.data.records[0].id).toBe(pending);
      const all = await records.repository.findByUserId('user-1');
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ amountMinor: sum(31000), merchant: 'YTT DEMO SHOP', categoryId: shopping, needsReview: false });
      // The review leaves it out for other TBC rows from now on (17.12.2026)
      const linked = await module.getImportLedger().linkedRecordOperations!('user-1');
      expect([...linked.get(pending)!]).toEqual([expect.stringMatching(/^tbc:/)]);
    });

    it('the closest of two purchases takes it, the other is written new', async () => {
      const tbc = await card();
      const fare = await guessedFare(tbc.id, '2026-12-15T11:46:00Z');
      const shopping = await category('shopping');

      const result = await commit.execute({ userId: 'user-1', body: { records: [
        shop(tbc.id, shopping, '2026-12-15T16:40:00+05:00', 'tbc:4000000032'),
        shop(tbc.id, shopping, '2026-12-15T16:45:00+05:00', 'tbc:4000000033'),
      ] } });

      if (!result.success) throw result.error;
      expect(result.data.records.map(item => item.id === fare)).toEqual([false, true]);
      expect(await count('transactions')).toBe(2);
    });
  });

  it('refuses a match of another kind and counts it against the limit of a commit', async () => {
    const bad = await commit.execute({ userId: 'user-1', body: { matched: [{ externalId: 'tbc:4000000020', kind: 'transfer', targetId: 'x' }] } });
    expect(bad.success).toBe(false);
    const twice = await commit.execute({
      userId: 'user-1',
      body: { matched: [{ externalId: 'tbc:4000000020', kind: 'record', targetId: 'x' }, { externalId: 'tbc:4000000020', kind: 'record', targetId: 'y' }] },
    });
    expect(twice.success).toBe(false);
  });

  it('a receipt shared to the app (#629) is written as `receipt`, its move as any, and sharing it again writes nothing', async () => {
    const tbc = await card();
    const humo = await account('Humo', 'card');
    const cafe = await category('cafe');
    const body = {
      records: [{
        externalId: 'receipt:uzum:0123456789abcdef0123', type: 'expense', amountMinor: sum(2500), accountId: tbc.id, categoryId: cafe,
        occurredAt: '2026-12-03T09:15:04+05:00', merchant: 'DEMO SERVICE',
      }, {
        externalId: 'receipt:payme:a1b2c3:fee', type: 'expense', amountMinor: sum(100), accountId: tbc.id, categoryId: cafe,
        occurredAt: '2026-11-13T09:00:00+05:00', merchant: 'Комиссия Payme',
      }],
      moves: [{
        externalIds: ['receipt:payme:a1b2c3', 'receipt:payme:a1b2c3:to'], fromAccountId: tbc.id, toAccountId: humo.id,
        amountMinor: sum(10000), occurredAt: '2026-11-13T09:00:00+05:00',
      }],
    };

    const first = await commit.execute({ userId: 'user-1', body });
    if (!first.success) throw first.error;
    expect(first.data.written).toEqual({ records: 2, moves: 1 });
    const written = await records.repository.findByUserId('user-1');
    expect(written.map(record => [record.source, record.clientId]).sort()).toEqual([
      ['receipt', 'stmt-receipt-payme-a1b2c3-fee'], ['receipt', 'stmt-receipt-uzum-0123456789abcdef0123'],
    ]);

    const again = await commit.execute({ userId: 'user-1', body });
    expect(again.success && again.data.written).toEqual({ records: 0, moves: 0 });
    expect(await count('transactions')).toBe(2);
    expect(await count('account_moves')).toBe(1);
  });

  it('a deleted record of a statement stays written: the next commit does not bring it back', async () => {
    const { body } = await statement();
    const first = await commit.execute({ userId: 'user-1', body: { records: [body.records[0]] } });
    if (!first.success) throw first.error;
    await records.repository.delete(first.data.records[0].id);

    const again = await commit.execute({ userId: 'user-1', body: { records: [body.records[0]] } });

    expect(again.success && again.data.records[0]).toMatchObject({ id: first.data.records[0].id, repeat: true });
    expect(await records.repository.findByUserId('user-1')).toHaveLength(0);
  });

  it('the change-number triggers (#480) number what the commit wrote, so the iOS copy gets it', async () => {
    const { body } = await statement();
    const [{ seq: before }] = await db.dataSource.query(`SELECT seq FROM sync_counter`);

    const result = await commit.execute({ userId: 'user-1', body });

    if (!result.success) throw result.error;
    const numbered = [
      ...(await db.dataSource.query(`SELECT sync_seq FROM transactions WHERE source = 'statement'`)),
      ...(await db.dataSource.query(`SELECT sync_seq FROM account_moves`)),
    ].map((row: { sync_seq: number }) => Number(row.sync_seq));
    expect(numbered).toHaveLength(5);
    expect(numbered.every(seq => seq > Number(before))).toBe(true);
    expect(new Set(numbered).size).toBe(5);
    const [{ seq: after }] = await db.dataSource.query(`SELECT seq FROM sync_counter`);
    expect(Number(after)).toBe(Math.max(...numbered));
  });

  describe('POST /api/statements/commit', () => {
    let server: TestServer;
    let userModule: UserModule;

    beforeEach(async () => {
      userModule = new UserModule(new SqliteUserRepository(db.dataSource), new SqliteUserSettingsRepository(db.dataSource));
      server = await startTestServer({ '/statements': createStatementRoutes(module, userModule) });
    });

    afterEach(async () => {
      await server.close();
    });

    const as = (body: unknown, devUser = 4242) => server.request('POST', '/api/statements/commit', { devUser, body });

    it('commits for the signed-in user, once; refuses without sign-in and with another user\'s account', async () => {
      const userId = (await userModule.getGetOrCreateUserUseCase().execute({ telegramId: '4242' })).id;
      const tbc = await card(userId);
      const cafe = await category('cafe', userId);
      const body = { records: [{ externalId: 'tbc:4000000001', type: 'expense', amountMinor: sum(17000), accountId: tbc.id, categoryId: cafe, occurredAt: '2026-11-08T10:00:00+05:00' }] };

      const first = await as(body);
      const second = await as(body);

      expect(first.status).toBe(200);
      expect(first.body.data.written).toEqual({ records: 1, moves: 0 });
      expect(second.status).toBe(200);
      expect(second.body.data.written).toEqual({ records: 0, moves: 0 });
      expect(second.body.data.records[0]).toMatchObject({ id: first.body.data.records[0].id, repeat: true });

      expect((await server.request('POST', '/api/statements/commit', { body })).status).toBe(401);
      expect((await as(body, 777)).status).toBe(404);
      expect((await as({ records: [] })).status).toBe(400);
      expect(await count('transactions')).toBe(1);
    });
  });
});

