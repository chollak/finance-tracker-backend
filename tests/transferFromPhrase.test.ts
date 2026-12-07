import { ProcessTextInputUseCase } from '../src/modules/voiceProcessing/application/processTextInput';
import { TranscriptionService } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { AccountModule } from '../src/modules/account/accountModule';
import { CaptureNotSavedError } from '../src/modules/voiceProcessing/domain/voiceErrors';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { recordsOn } from './helpers/records';

/** #763: «перевёл 200к с карты на наличные» moves the money between the accounts — a transfer, not a record. */
describe('a transfer between own accounts made from a phrase (#763)', () => {
  let db: TestDatabase;
  let records: ReturnType<typeof recordsOn>;
  let accounts: AccountModule;
  let openAI: jest.Mocked<Pick<TranscriptionService, 'analyzeInput'>>;
  let capture: ProcessTextInputUseCase;

  const migrated = prepareDatabaseOnce();
  const parsed = (amount: number, semanticType = 'own_transfer') => ({
    transactions: [{ intent: 'transaction' as const, amount, category: 'Переводы', description: 'Перевод', type: 'expense' as const, semanticType: semanticType as never, date: '2026-10-16' }],
    debts: [],
  });

  beforeEach(async () => {
    db = await migrated.open();
    records = recordsOn(db.dataSource);
    accounts = new AccountModule(records.accountRepository, undefined, records.moveRepository);
    openAI = { analyzeInput: jest.fn() };
    capture = new ProcessTextInputUseCase(
      openAI as unknown as TranscriptionService, records.create, undefined, records.catalog, undefined, accounts.ownTransfers()
    );
    // The first launch's «Карта», then «Наличные»
    await records.book.listForUser('user-1');
    const cash = await accounts.getCreateAccountUseCase().execute({
      userId: 'user-1', body: { name: 'Наличные', kind: 'cash', currency: 'UZS', openingDate: '2026-10-01' },
    });
    if (!cash.success) throw cash.error;
  });

  afterEach(async () => {
    await db.close();
  });

  const balances = async () => {
    const summary = await records.book.summary('user-1');
    return {
      total: summary.totalMinor,
      byName: Object.fromEntries(summary.accounts.map(account => [account.name, account.balanceMinor])),
    };
  };

  it('changes both balances, not «Всего», and writes no record', async () => {
    openAI.analyzeInput.mockResolvedValue(parsed(200000));
    const before = await balances();

    const result = await capture.execute('перевёл 200к с карты на наличные', 'user-1', { source: 'telegram', clientId: 'c-1' });

    expect(result.transactions).toEqual([]);
    expect(result.notWritten).toBeUndefined();
    expect(result.transfers).toEqual([
      expect.objectContaining({ fromAccount: 'Карта', toAccount: 'Наличные', amountMinor: 20000000, currency: 'UZS' }),
    ]);
    expect(result.transfers![0].repeated).toBeUndefined();
    const after = await balances();
    expect(after.total).toBe(before.total);
    expect(after.byName['Карта']).toBe(before.byName['Карта'] - 20000000);
    expect(after.byName['Наличные']).toBe(before.byName['Наличные'] + 20000000);
    const move = await records.moveRepository.findById(result.transfers![0].id);
    expect(move).toMatchObject({ kind: 'transfer', fromAmountMinor: 20000000, toAmountMinor: 20000000 });
  });

  it('the same capture sent again with its client id makes no second transfer', async () => {
    openAI.analyzeInput.mockResolvedValue(parsed(200000));
    const first = await capture.execute('перевёл 200к с карты на наличные', 'user-1', { source: 'miniapp', clientId: 'c-2' });
    const before = await balances();

    const again = await capture.execute('перевёл 200к с карты на наличные', 'user-1', { source: 'miniapp', clientId: 'c-2' });

    expect(again.transfers).toEqual([expect.objectContaining({ id: first.transfers![0].id, repeated: true })]);
    expect(await balances()).toEqual(before);
    expect(await records.moveRepository.findByUserId('user-1')).toHaveLength(1);
  });

  it('«Отменить» (the move deleted) gives both balances back; a repeat does not bring it back', async () => {
    openAI.analyzeInput.mockResolvedValue(parsed(200000));
    const before = await balances();
    const made = await capture.execute('перевёл 200к с карты на наличные', 'user-1', { source: 'telegram', clientId: 'c-3' });

    const undone = await accounts.getSetMoveDeletedUseCase().execute({ userId: 'user-1', moveId: made.transfers![0].id, deleted: true });
    expect(undone.success).toBe(true);
    expect(await balances()).toEqual(before);

    await capture.execute('перевёл 200к с карты на наличные', 'user-1', { source: 'telegram', clientId: 'c-3' });
    expect(await balances()).toEqual(before);
  });

  it('a transfer the accounts do not allow: refused with both names, nothing moved', async () => {
    openAI.analyzeInput.mockResolvedValue(parsed(200000));
    const refusing = new ProcessTextInputUseCase(
      openAI as unknown as TranscriptionService, records.create, undefined, records.catalog, undefined,
      { transfer: async () => ({ refused: true }) }
    );
    const before = await balances();

    const result = await refusing.execute('перевёл 200к с карты на наличные', 'user-1', { source: 'telegram' });

    expect(result.transfers).toBeUndefined();
    expect(result.notWritten).toEqual([expect.objectContaining({ reason: 'own_transfer', fromAccount: 'Карта', toAccount: 'Наличные' })]);
    expect(await balances()).toEqual(before);
  });

  it('a date before an account was opened is refused by the account module', async () => {
    const own = await records.book.listForUser('user-1');
    const [card, cash] = ['Карта', 'Наличные'].map(name => own.find(account => account.name === name)!);

    const made = await accounts.ownTransfers().transfer({
      userId: 'user-1', fromAccountId: card.id, toAccountId: cash.id, amountMinor: 100, date: '2020-01-01', note: null, clientId: 'c-old',
    });

    expect(made).toEqual({ refused: true });
  });

  it('a transfer that could not be stored fails the capture', async () => {
    openAI.analyzeInput.mockResolvedValue(parsed(200000));
    const failing = new ProcessTextInputUseCase(
      openAI as unknown as TranscriptionService, records.create, undefined, records.catalog, undefined,
      { transfer: () => Promise.reject(new Error('disk full')) }
    );

    await expect(failing.execute('перевёл 200к с карты на наличные', 'user-1', { source: 'telegram' })).rejects.toBeInstanceOf(CaptureNotSavedError);
  });

  it('«снял 500к в банкомате» moves money to the cash account', async () => {
    openAI.analyzeInput.mockResolvedValue(parsed(500000, 'cash_withdrawal'));

    const result = await capture.execute('снял 500к в банкомате', 'user-1', { source: 'telegram' });

    expect(result.transfers).toEqual([expect.objectContaining({ fromAccount: 'Карта', toAccount: 'Наличные', amountMinor: 50000000 })]);
  });
});
