import { AskKapelkaUseCase, QuestionAnswerer } from '../src/modules/transaction/application/askKapelka';
import { AssistantCommands, parseAssistantAction } from '../src/modules/transaction/application/assistantCommands';
import { PeriodTotalsService } from '../src/modules/transaction/application/periodTotalsService';
import {
  AssistantRequest, AssistantTurn, dayLabel, editFieldsOf, findRecords, moneyLabel, recordLabel,
} from '../src/modules/transaction/domain/assistantCommand';
import { Transaction } from '../src/modules/transaction/domain/transactionEntity';
import { TransactionModule } from '../src/modules/transaction/transactionModule';
import { SqliteTransactionRepository } from '../src/modules/transaction/infrastructure/persistence/SqliteTransactionRepository';
import { CategoryModule } from '../src/modules/category/categoryModule';
import { SqliteCategoryRepository } from '../src/modules/category/infrastructure/SqliteCategoryRepository';
import { AccountModule } from '../src/modules/account/accountModule';
import { SqliteAccountRepository } from '../src/modules/account/infrastructure/SqliteAccountRepository';
import { SqliteAccountMoveRepository } from '../src/modules/account/infrastructure/SqliteAccountMoveRepository';
import { createAskRoutes } from '../src/modules/transaction/presentation/controllers/askController';
import { UserModule } from '../src/modules/user/userModule';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';
import { assistantTurnOf } from '../src/modules/voiceProcessing/infrastructure/assistantTools';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { startTestServer, TestServer } from './helpers/testServer';

const TODAY = '2026-12-08';
const now = () => new Date('2026-12-08T08:00:00Z');

function record(fields: Partial<Transaction> & Pick<Transaction, 'date' | 'amountMinor'>): Transaction {
  return {
    id: `r-${fields.date}-${fields.amountMinor}`, category: 'Еда', description: '', amount: fields.amountMinor! / 100,
    type: 'expense', semanticType: 'expense', userId: 'u1', currency: 'UZS', ...fields,
  };
}

describe('AI assistant: change and delete records by a phrase (#896)', () => {
  describe('finding the records a phrase means', () => {
    const records = [
      record({ date: '2026-12-06', amountMinor: 2_400_000, description: 'Такси', category: 'Транспорт' }),
      record({ date: '2026-12-06', amountMinor: 2_500_000, description: 'Кофе', category: 'Кафе' }),
      record({ date: '2026-12-07', amountMinor: 1_800_000, merchant: 'Yandex Go', category: 'Транспорт' }),
      record({ date: '2026-12-07', amountMinor: 3_000_000, description: 'обед', category: 'Кафе' }),
      record({ date: '2026-10-01', amountMinor: 2_400_000, description: 'Такси', category: 'Транспорт' }),
    ];

    it('finds «2 дня назад … 24 тысячи» by the day and the amount', () => {
      const found = findRecords(records, { from: '2026-12-06', to: '2026-12-06', amount: 24000 }, TODAY);
      expect(found).toEqual({ records: [records[0]], exact: true });
    });

    it('finds «вчерашнее такси» by the merchant or the category name, not only the note', () => {
      expect(findRecords(records, { from: '2026-12-07', to: '2026-12-07', words: ['такси', 'Yandex'] }, TODAY))
        .toEqual({ records: [records[2]], exact: true });
      expect(findRecords(records, { from: '2026-12-07', to: '2026-12-07', words: ['транспорт'] }, TODAY).records).toEqual([records[2]]);
    });

    it('without a day searches the last month only, newest first', () => {
      expect(findRecords(records, { words: ['такси'] }, TODAY).records).toEqual([records[0]]);
      expect(findRecords(records, { words: ['транспорт'] }, TODAY).records).toEqual([records[2], records[0]]);
    });

    it('drops a condition that finds nothing, and then is not exact: the person chooses', () => {
      const byWrongWord = findRecords(records, { from: '2026-12-06', to: '2026-12-06', amount: 24000, words: ['бензин'] }, TODAY);
      expect(byWrongWord).toEqual({ records: [records[0]], exact: false });
      const byNearAmount = findRecords(records, { from: '2026-12-06', to: '2026-12-06', amount: 24500 }, TODAY);
      expect(byNearAmount.exact).toBe(false);
      expect(byNearAmount.records).toHaveLength(2);
      expect(byNearAmount.records).toEqual(expect.arrayContaining([records[0], records[1]]));
    });

    it('finds nothing outside the days', () => {
      expect(findRecords(records, { from: '2026-12-01', to: '2026-12-02' }, TODAY)).toEqual({ records: [], exact: false });
    });

    it('names records and money the short way', () => {
      expect(recordLabel(records[0], TODAY)).toBe('Такси · 24 000 сум · 6 дек');
      expect(recordLabel(records[2], TODAY)).toBe('Yandex Go · 18 000 сум · вчера');
      expect(dayLabel(TODAY, TODAY)).toBe('сегодня');
      expect(moneyLabel(1250, 'USD')).toBe('12.50 $');
    });

    it('turns changes into fields of an edit, and nothing into null', () => {
      expect(editFieldsOf({ amount: 35000, note: ' такси домой ' })).toEqual({ amountMinor: 3_500_000, description: 'такси домой' });
      expect(editFieldsOf({ amount: -1, date: '2026-13-01' })).toBeNull();
    });
  });

  describe('reading the model’s answer', () => {
    const call = (name: string, args: unknown) => ({
      role: 'assistant' as const, content: null, refusal: null,
      tool_calls: [{ id: 'c1', type: 'function' as const, function: { name, arguments: JSON.stringify(args) } }],
    });

    it('reads a change: only the fields that hold what the tool says', () => {
      expect(assistantTurnOf(call('change_records', {
        target: { date_from: '2026-12-06', date_to: '2026-12-06', amount: '24 000', words: ['такси', 7], all: 'yes' },
        changes: { amount: 35000, date: 'вчера', category: '' },
      }))).toEqual({
        kind: 'change',
        target: { from: '2026-12-06', to: '2026-12-06', amount: 24000, words: ['такси'] },
        changes: { amount: 35000 },
      });
    });

    it('reads a delete, a text answer, and nothing for an unknown tool or bad arguments', () => {
      expect(assistantTurnOf(call('delete_records', { target: { words: ['такси'], all: true } })))
        .toEqual({ kind: 'delete', target: { words: ['такси'], all: true } });
      expect(assistantTurnOf({ role: 'assistant', content: ' Еда — 50 000 сум. ', refusal: null }))
        .toEqual({ kind: 'answer', text: 'Еда — 50 000 сум.' });
      expect(assistantTurnOf(call('drop_table', {}))).toBeNull();
      expect(assistantTurnOf({ ...call('delete_records', {}), tool_calls: [{ id: 'c', type: 'function', function: { name: 'delete_records', arguments: '{' } }] })).toBeNull();
      expect(assistantTurnOf(undefined)).toBeNull();
    });
  });

  describe('actions sent back by a client', () => {
    it('takes only the actions the assistant gives', () => {
      expect(parseAssistantAction({ kind: 'delete', ids: ['a'] })).toEqual({ kind: 'delete', ids: ['a'] });
      expect(parseAssistantAction({ kind: 'update', edits: [{ id: 'a', fields: { amountMinor: 100, description: null } }] }))
        .toEqual({ kind: 'update', edits: [{ id: 'a', fields: { amountMinor: 100, description: null } }] });
      expect(parseAssistantAction({ kind: 'update', edits: [{ id: 'a', fields: { userId: 'someone' } }] })).toBeNull();
      expect(parseAssistantAction({ kind: 'update', edits: [{ id: 'a', fields: { amountMinor: 1.5 } }] })).toBeNull();
      expect(parseAssistantAction({ kind: 'delete', ids: [] })).toBeNull();
      expect(parseAssistantAction({ kind: 'delete', ids: Array.from({ length: 21 }, (_, i) => `id${i}`) })).toBeNull();
      expect(parseAssistantAction({ kind: 'drop' })).toBeNull();
      expect(parseAssistantAction('delete')).toBeNull();
    });
  });

  describe('POST /api/ask and /api/ask/apply', () => {
    const migrated = prepareDatabaseOnce();
    let db: TestDatabase;
    let server: TestServer;
    let module: TransactionModule;
    let userId: string;
    let otherId: string;
    let turn: AssistantTurn;

    const answerer: QuestionAnswerer = {
      assist: async (_request: AssistantRequest) => turn,
    };

    async function write(fields: Partial<Transaction> & Pick<Transaction, 'date' | 'amountMinor'>, owner = userId): Promise<string> {
      const result = await module.getCreateTransactionUseCase().execute({
        category: 'Транспорт', description: '', amount: fields.amountMinor! / 100, type: 'expense', userId: owner, currency: 'UZS', ...fields,
      });
      if (!result.success) throw result.error;
      return result.data;
    }

    const ask = (question: string) => server.request('POST', '/api/ask', { devUser: 777, body: { question } });
    const apply = (action: unknown, devUser = 777) => server.request('POST', '/api/ask/apply', { devUser, body: { action } });
    const find = (id: string) => module.getGetTransactionByIdUseCase().execute(id).then(result => (result.success ? result.data : null));

    beforeEach(async () => {
      db = await migrated.open();
      const ds = db.dataSource;
      const categoryModule = new CategoryModule(new SqliteCategoryRepository(ds));
      const accountModule = new AccountModule(new SqliteAccountRepository(ds), undefined, new SqliteAccountMoveRepository(ds));
      module = new TransactionModule(new SqliteTransactionRepository(ds), {
        categoryResolver: categoryModule.getCatalog(), accountResolver: accountModule.getBook(),
      });
      const userModule = new UserModule(new SqliteUserRepository(ds));
      userId = (await userModule.getGetOrCreateUserUseCase().execute({ telegramId: '777' })).id;
      otherId = (await userModule.getGetOrCreateUserUseCase().execute({ telegramId: '888' })).id;
      const commands = new AssistantCommands(
        new SqliteTransactionRepository(ds), module.getUpdateTransactionUseCase(), module.getDeleteTransactionUseCase(), module.getRestoreTransactionUseCase()
      );
      const useCase = new AskKapelkaUseCase(new SqliteTransactionRepository(ds), new PeriodTotalsService(), answerer, commands, now);
      server = await startTestServer({ '/ask': createAskRoutes(useCase, userModule) });
    });

    afterEach(async () => {
      await server.close();
      await db.close();
    });

    it('«2 дня назад купил за 24 тысячи, поправь на 35»: one record found for sure is edited at once, with «Отменить»', async () => {
      const id = await write({ date: '2026-12-06', amountMinor: 2_400_000, description: 'Такси' });
      await write({ date: '2026-12-06', amountMinor: 2_400_000, description: 'Такси' }, otherId);
      turn = { kind: 'change', target: { from: '2026-12-06', to: '2026-12-06', amount: 24000 }, changes: { amount: 35000 } };

      const response = await ask('2 дня назад купил за 24 тысячи, поправь на 35');

      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({
        answer: 'Поправил. Такси: 24 000 сум → 35 000 сум.',
        asOf: TODAY,
        done: { undo: { kind: 'update', edits: [{ id, fields: { amountMinor: 2_400_000 } }] } },
      });
      expect((await find(id))?.amountMinor).toBe(3_500_000);

      const undone = await apply(response.body.data.done.undo);
      expect(undone.status).toBe(200);
      expect((await find(id))?.amountMinor).toBe(2_400_000);
    });

    it('«удали вчерашнее такси»: a delete waits for the confirmation, then can be undone', async () => {
      const id = await write({ date: '2026-12-07', amountMinor: 1_800_000, description: 'такси' });
      turn = { kind: 'delete', target: { from: '2026-12-07', to: '2026-12-07', words: ['такси'] } };

      const response = await ask('удали вчерашнее такси');
      expect(response.body.data).toEqual({
        answer: 'Удалить «такси · 18 000 сум · вчера»?',
        asOf: TODAY,
        confirm: { label: 'Удалить', action: { kind: 'delete', ids: [id] } },
      });
      expect(await find(id)).not.toBeNull();

      const confirmed = await apply(response.body.data.confirm.action);
      expect(confirmed.body.data).toMatchObject({ answer: 'Удалил «такси · 18 000 сум · вчера».', done: { undo: { kind: 'restore', ids: [id] } } });
      expect(await find(id)).toBeNull();

      await apply(confirmed.body.data.done.undo);
      expect(await find(id)).not.toBeNull();
    });

    it('several that fit are offered to choose from; nothing changes before the pick', async () => {
      const first = await write({ date: '2026-12-07', amountMinor: 1_800_000, description: 'такси' });
      const second = await write({ date: '2026-12-07', amountMinor: 2_000_000, description: 'такси' });
      turn = { kind: 'change', target: { from: '2026-12-07', to: '2026-12-07', words: ['такси'] }, changes: { amount: 25000 } };

      const response = await ask('вчерашнее такси было 25');
      expect(response.body.data.answer).toBe('Какую запись поправить?');
      expect(response.body.data.choices).toHaveLength(2);
      expect((await find(first))?.amountMinor).toBe(1_800_000);
      expect((await find(second))?.amountMinor).toBe(2_000_000);

      const picked = response.body.data.choices.find((choice: { label: string }) => choice.label.includes('18 000'));
      await apply(picked.action);
      expect((await find(first))?.amountMinor).toBe(2_500_000);
      expect((await find(second))?.amountMinor).toBe(2_000_000);
    });

    it('«удали все такси за вчера» confirms all of them at once', async () => {
      const ids = [
        await write({ date: '2026-12-07', amountMinor: 1_800_000, description: 'такси' }),
        await write({ date: '2026-12-07', amountMinor: 2_000_000, description: 'такси' }),
      ];
      turn = { kind: 'delete', target: { from: '2026-12-07', to: '2026-12-07', words: ['такси'], all: true } };

      const response = await ask('удали все такси за вчера');
      expect(response.body.data.answer).toMatch(/^Удалить 2 записи\?/);
      expect([...response.body.data.confirm.action.ids].sort()).toEqual([...ids].sort());
    });

    it('says when nothing fits', async () => {
      await write({ date: '2026-12-07', amountMinor: 1_800_000, description: 'такси' });
      turn = { kind: 'delete', target: { from: '2026-12-01', to: '2026-12-01' } };
      expect((await ask('удали запись за 1 декабря')).body.data).toEqual({ answer: 'Не нашёл такую запись. Уточните день, сумму или что это было.', asOf: TODAY });
    });

    it('never applies an action to someone else’s record, and refuses an action it did not give', async () => {
      const id = await write({ date: '2026-12-07', amountMinor: 1_800_000, description: 'такси' }, otherId);
      expect((await apply({ kind: 'delete', ids: [id] })).status).toBe(404);
      expect(await find(id)).not.toBeNull();
      expect((await apply({ kind: 'update', edits: [{ id, fields: { userId } }] })).status).toBe(400);
      expect((await server.request('POST', '/api/ask/apply', { body: { action: { kind: 'delete', ids: [id] } } })).status).toBe(401);
    });
  });
});
