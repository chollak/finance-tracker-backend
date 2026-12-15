import { AskKapelkaUseCase, NO_RECORDS_ANSWER, QuestionAnswerer } from '../src/modules/transaction/application/askKapelka';
import { AssistantCommands } from '../src/modules/transaction/application/assistantCommands';
import { AssistantRequest, AssistantTurn } from '../src/modules/transaction/domain/assistantCommand';
import { PeriodTotalsService } from '../src/modules/transaction/application/periodTotalsService';
import { buildAskFacts, cleanQuestion, monthStart, QUESTION_LIMIT } from '../src/modules/transaction/domain/askFacts';
import { Transaction } from '../src/modules/transaction/domain/transactionEntity';
import { TransactionRepository } from '../src/modules/transaction/domain/transactionRepository';
import { createAskRoutes } from '../src/modules/transaction/presentation/controllers/askController';
import { UserModule } from '../src/modules/user/userModule';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { startTestServer, TestServer } from './helpers/testServer';

function record(fields: Partial<Transaction> & Pick<Transaction, 'date' | 'amountMinor'>): Transaction {
  return {
    category: 'Еда', description: '', amount: fields.amountMinor! / 100, type: 'expense', semanticType: 'expense',
    userId: 'u1', currency: 'UZS', ...fields,
  };
}

/** Only the date range is read; records outside it are left out as the repository does. */
function repositoryOf(records: Transaction[]): { repository: TransactionRepository; asked: Array<[string, string]> } {
  const asked: Array<[string, string]> = [];
  const repository = {
    getByUserIdAndDateRange: async (_userId: string, from: string, to: string) => {
      asked.push([from, to]);
      return records.filter(r => r.date.slice(0, 10) >= from && r.date.slice(0, 10) <= to);
    },
  } as unknown as TransactionRepository;
  return { repository, asked };
}

class FakeAnswerer implements QuestionAnswerer {
  calls: AssistantRequest[] = [];
  constructor(private answer = '  Больше всего — на еду.  ') {}
  async assist(request: AssistantRequest): Promise<AssistantTurn> {
    this.calls.push(request);
    return { kind: 'answer', text: this.answer };
  }
}

/** Commands are not reached by a question: `assistantCommands.test.ts` checks them. */
const commands = {} as AssistantCommands;

const now = () => new Date('2026-12-07T08:00:00Z');

describe('«Спросить Kapelka» (roadmap №9)', () => {
  describe('facts', () => {
    it('cleans the question: spaces, empty, too long', () => {
      expect(cleanQuestion('  сколько   на еду?\n')).toBe('сколько на еду?');
      expect(cleanQuestion('   ')).toBeNull();
      expect(cleanQuestion(42)).toBeNull();
      expect(cleanQuestion('я'.repeat(QUESTION_LIMIT))).toHaveLength(QUESTION_LIMIT);
      expect(cleanQuestion('я'.repeat(QUESTION_LIMIT + 1))).toBeNull();
    });

    it('counts month starts across a year', () => {
      expect(monthStart('2026-12-07', 0)).toBe('2026-12-01');
      expect(monthStart('2026-12-07', 5)).toBe('2026-07-01');
      expect(monthStart('2026-02-28', 3)).toBe('2025-11-01');
    });

    it('gives monthly totals, top categories and merchants — never notes or phrases', () => {
      const facts = buildAskFacts({
        today: '2026-12-07',
        usdRateMinor: null,
        records: [
          record({ date: '2026-12-02', amountMinor: 5_000_000, category: 'Еда', merchant: 'Korzinka', description: 'секрет', originalText: 'фраза' }),
          record({ date: '2026-12-03', amountMinor: 2_000_000, category: 'Транспорт', merchant: 'Yandex Go' }),
          record({ date: '2026-12-04', amountMinor: 1_000_000, category: 'Еда', merchant: 'Korzinka' }),
          record({ date: '2026-11-10', amountMinor: 900_000_000, category: 'Зарплата', type: 'income', semanticType: 'income' }),
          record({ date: '2026-11-11', amountMinor: 12_345_600, category: 'Дом' }),
          record({ date: '2026-12-05', amountMinor: 1_000, currency: 'USD', category: 'Подписки', merchant: 'Apple' }),
          record({ date: '2026-12-06', amountMinor: 700_000, category: 'Еда', needsReview: true }),
        ],
      });
      expect(facts).toContain('Сегодня 2026-12-07.');
      expect(facts).toContain('2026-11: расходы 123 456 сум, доходы 9 000 000 сум, записей 2; по категориям: Дом 123 456');
      expect(facts).toContain('2026-12 (по 07): расходы 80 000 сум');
      expect(facts).toContain('по категориям: Еда 60 000, Транспорт 20 000');
      expect(facts).toContain('Магазины за 90 дней: Korzinka 60 000 (2 раз), Yandex Go 20 000 (1 раз)');
      expect(facts).toContain('Записи в долларах не посчитаны: нет курса.');
      expect(facts).not.toContain('секрет');
      expect(facts).not.toContain('фраза');
    });
  });

  describe('use case', () => {
    it('reads six months and answers from the facts', async () => {
      const { repository, asked } = repositoryOf([record({ date: '2026-12-02', amountMinor: 5_000_000, merchant: 'Korzinka' })]);
      const answerer = new FakeAnswerer();
      const result = await new AskKapelkaUseCase(repository, new PeriodTotalsService(), answerer, commands, now)
        .execute({ userId: 'u1', question: ' Куда ушли деньги? ' });
      expect(result).toEqual({ success: true, data: { answer: 'Больше всего — на еду.', asOf: '2026-12-07' } });
      expect(asked).toEqual([['2026-07-01', '2026-12-07']]);
      expect(answerer.calls[0].question).toBe('Куда ушли деньги?');
      expect(answerer.calls[0].facts).toContain('Korzinka 50 000');
    });

    it('gives the balances and what can be put aside when the accounts are read (#978)', async () => {
      const { repository } = repositoryOf([record({ date: '2026-12-02', amountMinor: 5_000_000 })]);
      const answerer = new FakeAnswerer();
      const accounts = async () => [{ id: 'a', name: 'Карта', currency: 'UZS', balanceMinor: 300_000_000, uzsMinor: 300_000_000, goal: false }];
      await new AskKapelkaUseCase(repository, new PeriodTotalsService(), answerer, commands, now, accounts)
        .execute({ userId: 'u1', question: 'Сколько положить на вклад?' });
      expect(answerer.calls[0].facts).toContain('Остатки счетов сейчас: Карта 3 000 000 сум.');
      expect(answerer.calls[0].facts).toContain('можно отложить');
    });

    it('answers from the months alone when the accounts are not read', async () => {
      const { repository } = repositoryOf([record({ date: '2026-12-02', amountMinor: 5_000_000 })]);
      const answerer = new FakeAnswerer();
      const broken = async () => { throw new Error('database is locked'); };
      const result = await new AskKapelkaUseCase(repository, new PeriodTotalsService(), answerer, commands, now, broken)
        .execute({ userId: 'u1', question: 'Сколько положить на вклад?' });
      expect(result.success).toBe(true);
      expect(answerer.calls[0].facts).not.toContain('Остатки счетов');
    });

    it('does not ask the AI without records', async () => {
      const answerer = new FakeAnswerer();
      const result = await new AskKapelkaUseCase(repositoryOf([]).repository, new PeriodTotalsService(), answerer, commands, now)
        .execute({ userId: 'u1', question: 'Сколько на еду?' });
      expect(result).toEqual({ success: true, data: { answer: NO_RECORDS_ANSWER, asOf: '2026-12-07' } });
      expect(answerer.calls).toHaveLength(0);
    });

    it('refuses an empty question', async () => {
      const result = await new AskKapelkaUseCase(repositoryOf([]).repository, new PeriodTotalsService(), new FakeAnswerer(), commands, now)
        .execute({ userId: 'u1', question: '' });
      expect(result.success).toBe(false);
    });
  });

  describe('POST /api/ask', () => {
    let db: TestDatabase;
    let server: TestServer;
    let answerer: QuestionAnswerer;
    const migrated = prepareDatabaseOnce();

    beforeEach(async () => {
      db = await migrated.open();
      const userModule = new UserModule(new SqliteUserRepository(db.dataSource));
      const { repository } = repositoryOf([record({ date: '2026-12-02', amountMinor: 5_000_000 })]);
      answerer = new FakeAnswerer('Еда — 50 000 сум.');
      server = await startTestServer({ '/ask': createAskRoutes(new AskKapelkaUseCase(repository, new PeriodTotalsService(), answerer, commands, now), userModule) });
    });

    afterEach(async () => {
      await server.close();
      await db.close();
    });

    it('answers a signed-in user', async () => {
      const response = await server.request('POST', '/api/ask', { devUser: 777, body: { question: 'Сколько на еду?' } });
      expect(response.status).toBe(200);
      expect(response.body.data).toEqual({ answer: 'Еда — 50 000 сум.', asOf: '2026-12-07' });
    });

    it('rejects a missing question and an unknown user', async () => {
      expect((await server.request('POST', '/api/ask', { devUser: 777, body: {} })).status).toBe(400);
      expect((await server.request('POST', '/api/ask', { body: { question: 'Сколько?' } })).status).toBe(401);
    });

    it('says the AI failed as a service error', async () => {
      (answerer as FakeAnswerer).assist = async () => { throw (await import('../src/shared/domain/errors/AppError')).ErrorFactory.externalService('OpenAI Chat'); };
      const response = await server.request('POST', '/api/ask', { devUser: 777, body: { question: 'Сколько?' } });
      expect(response.status).toBeGreaterThanOrEqual(500);
    });
  });
});
