import { randomUUID } from 'crypto';
import { MerchantRuleBook } from '../src/modules/category/application/merchantRules';
import { SqliteMerchantRuleRepository } from '../src/modules/category/infrastructure/SqliteMerchantRuleRepository';
import { createMerchantRuleRoutes } from '../src/modules/category/presentation/merchantRuleController';
import { UserModule } from '../src/modules/user/userModule';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';
import { ProcessTextInputUseCase } from '../src/modules/voiceProcessing/application/processTextInput';
import { RecordPaymentUseCase } from '../src/modules/voiceProcessing/application/recordPayment';
import { TranscriptionService } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { QuickCaptureService } from '../src/modules/quickCapture/application/quickCaptureService';
import { guessCategory } from '../src/modules/statementImport/domain/categoryGuessing';
import { Category } from '../src/modules/category/domain/category';
import { matchMerchantRule } from '../src/modules/voiceProcessing/domain/merchantRuleMatch';
import { confirmedRecordsFrom } from '../src/modules/voiceProcessing/application/confirmedRecords';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { recordsOn } from './helpers/records';
import { startTestServer, TestServer } from './helpers/testServer';

/** Roadmap №4: the user's own rules «магазин → категория», before anything learned or guessed. */
describe('merchant rules (roadmap №4)', () => {
  let db: TestDatabase;
  let records: ReturnType<typeof recordsOn>;
  let rules: MerchantRuleBook;
  const migrated = prepareDatabaseOnce();

  beforeEach(async () => {
    db = await migrated.open();
    records = recordsOn(db.dataSource);
    rules = new MerchantRuleBook(new SqliteMerchantRuleRepository(db.dataSource), records.catalog);
  });

  afterEach(async () => {
    await db.close();
  });

  const categoryId = async (userId: string, name: string) =>
    (await records.catalog.listForUser(userId)).find(category => category.name === name)!.id;

  describe('/api/merchant-rules', () => {
    let server: TestServer;
    let userId: string;

    beforeEach(async () => {
      const userModule = new UserModule(new SqliteUserRepository(db.dataSource));
      server = await startTestServer({ '/merchant-rules': createMerchantRuleRoutes(rules, userModule) });
      // The dev user's id: the first request makes the user
      await as('GET', '/api/merchant-rules');
      userId = (await db.dataSource.query('SELECT id FROM users LIMIT 1'))[0].id;
    });

    afterEach(async () => {
      await server.close();
    });

    const as = (method: string, url: string, body?: unknown) => server.request(method, url, { devUser: 777, body });

    it('puts, replaces, lists and deletes a rule by the merchant key', async () => {
      const cafe = await categoryId(userId, 'Кафе');
      const groceries = await categoryId(userId, 'Продукты');

      const put = await as('PUT', '/api/merchant-rules', { merchant: '  KORZINKA   24 ', categoryId: cafe });
      expect(put.status).toBe(200);
      expect(put.body.data).toMatchObject({ merchant: 'KORZINKA 24', merchantKey: 'korzinka', categoryId: cafe });

      // Another shop of the chain is the same merchant: the rule is replaced, not added
      await as('PUT', '/api/merchant-rules', { merchant: 'Korzinka 7', categoryId: groceries });
      const list = await as('GET', '/api/merchant-rules');
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0]).toMatchObject({ merchant: 'Korzinka 7', categoryId: groceries });

      expect((await as('DELETE', '/api/merchant-rules/korzinka')).status).toBe(200);
      expect((await as('GET', '/api/merchant-rules')).body.data).toEqual([]);
      expect((await as('DELETE', '/api/merchant-rules/korzinka')).status).toBe(404);
      expect((await server.request('GET', '/api/merchant-rules')).status).toBe(401);
    });

    it('refuses a merchant without words, an income or unknown category and other fields', async () => {
      const cafe = await categoryId(userId, 'Кафе');
      const salary = await categoryId(userId, 'Зарплата');
      expect((await as('PUT', '/api/merchant-rules', { merchant: '7777', categoryId: cafe })).status).toBe(400);
      expect((await as('PUT', '/api/merchant-rules', { merchant: 'EVOS', categoryId: salary })).status).toBe(400);
      expect((await as('PUT', '/api/merchant-rules', { merchant: 'EVOS', categoryId: randomUUID() })).status).toBe(404);
      expect((await as('PUT', '/api/merchant-rules', { merchant: 'EVOS', categoryId: cafe, color: 'mint' })).status).toBe(400);
      expect((await as('PUT', '/api/merchant-rules', [])).status).toBe(400);
      expect((await as('GET', '/api/merchant-rules')).body.data).toEqual([]);
    });
  });

  describe('a card payment', () => {
    const USER = 'user-rules';

    it('goes to the category of the rule, before the merchant words and the AI; a hidden category gives none', async () => {
      const openAI = { analyzeInput: jest.fn(), categoryOfMerchant: jest.fn().mockResolvedValue('Покупки') };
      const parser = openAI as unknown as TranscriptionService;
      const pipeline = new ProcessTextInputUseCase(parser, records.create, records.catalog);
      const payments = new RecordPaymentUseCase(parser, records.create, records.catalog, undefined, rules);
      const service = new QuickCaptureService(pipeline, records.repository, () => new Date('2026-12-07T09:00:00Z'), payments);
      const pay = () => service.capturePayment({
        userId: USER, amountMinor: 2_500_000, currency: 'UZS', merchant: 'ZZQX 77', clientId: randomUUID(),
      });

      const cafe = await categoryId(USER, 'Кафе');
      expect((await rules.put(USER, { merchant: 'ZZQX 78', categoryId: cafe })).success).toBe(true);

      const ruled = (await pay()).transactions[0];
      expect(ruled.category).toBe('Кафе');
      expect(ruled.assumptions).not.toContainEqual(expect.objectContaining({ kind: 'category' }));
      expect(openAI.categoryOfMerchant).not.toHaveBeenCalled();

      await db.dataSource.query('UPDATE categories SET is_hidden = 1 WHERE id = ?', [cafe]);
      expect((await pay()).transactions[0].category).toBe('Покупки');
      expect(await rules.rulesOf(USER)).toEqual(new Map());
    });
  });

  describe('a statement row', () => {
    const category = (id: string, name: string, presetKey: string | null = null): Category => ({
      id, userId: 'u', type: 'expense', name, color: 'peach', isHidden: false, isOther: false, sortOrder: 10, presetKey, parentId: null,
    });

    it('takes the rule surely, before a lesson and the history', () => {
      const categories = [category('cafe', 'Кафе', 'cafe'), category('food', 'Продукты', 'groceries')];
      const history = new Map([['expense\u0000korzinka', new Map([['food', 3]])]]);
      const guess = guessCategory(
        { merchant: 'KORZINKA 24', type: 'expense', kind: 'purchase' },
        { categories, learnedMerchants: new Map([['korzinka', 'groceries']]), merchantRules: new Map([['korzinka', 'cafe']]), history }
      );
      expect(guess).toMatchObject({ id: 'cafe', by: 'lesson', sure: true });

      const withoutRule = guessCategory(
        { merchant: 'KORZINKA 24', type: 'expense', kind: 'purchase' },
        { categories, learnedMerchants: new Map(), history }
      );
      expect(withoutRule).toMatchObject({ id: 'food', by: 'history' });
    });

    it('a merchant the dictionary names is a guess by its words: «YANDEX GO» is «Транспорт» (#927)', () => {
      const categories = [category('cafe', 'Кафе', 'cafe'), category('road', 'Транспорт', 'transport')];
      const context = { categories, learnedMerchants: new Map<string, string>(), history: new Map() };
      expect(guessCategory({ merchant: 'YANDEX GO', type: 'expense', kind: 'purchase' }, context))
        .toMatchObject({ id: 'road', by: 'words', sure: false });
      expect(guessCategory({ merchant: 'TASHKENT METRO', type: 'expense', kind: 'purchase' }, context))
        .toMatchObject({ id: 'road', by: 'words' });
      expect(guessCategory({ merchant: 'ZZQX LLC', type: 'expense', kind: 'purchase' }, context)).toBeNull();
    });
  });
  describe('matching a merchant (#918)', () => {
    const rules = new Map([['korzinka', 'food'], ['korzinka smart', 'snacks'], ['yandex', 'taxi'], ['zzqx', 'cafe']]);

    it('finds the rule by its key, then by the rule of most words the merchant starts with', () => {
      expect(matchMerchantRule(rules, 'ZZQX 77')).toBe('cafe');
      expect(matchMerchantRule(rules, 'KORZINKA CHILONZOR TASHKENT')).toBe('food');
      expect(matchMerchantRule(rules, 'Korzinka Smart Yunusobod')).toBe('snacks');
      expect(matchMerchantRule(rules, 'MINI KORZINKA')).toBeUndefined();
    });

    it('takes a bare brand only whole, and nothing for a merchant without words', () => {
      expect(matchMerchantRule(rules, 'Yandex')).toBe('taxi');
      expect(matchMerchantRule(rules, 'Yandex Eda')).toBeUndefined();
      expect(matchMerchantRule(rules, '7777')).toBeUndefined();
      expect(matchMerchantRule(rules, undefined)).toBeUndefined();
    });
  });

  describe('a phrase (#918)', () => {
    const USER = 'user-phrase-rules';

    it('goes to the category of the rule — the simple one without the AI, the AI one by its merchant — not a guess', async () => {
      const openAI = {
        analyzeInput: jest.fn().mockResolvedValue({
          transactions: [{
            intent: 'transaction', amount: 120000, category: 'Покупки', type: 'expense', semanticType: 'expense',
            needsReview: false, date: '2026-12-07', merchant: 'Korzinka', description: 'Продукты в корзинке', confidence: 0.9,
          }],
        }),
        categoryOfMerchant: jest.fn(),
      };
      const pipeline = new ProcessTextInputUseCase(
        openAI as unknown as TranscriptionService, records.create, records.catalog, undefined, undefined, rules
      );
      const cafe = await categoryId(USER, 'Кафе');
      expect((await rules.put(USER, { merchant: 'Korzinka', categoryId: cafe })).success).toBe(true);

      const simple = (await pipeline.execute('korzinka smart 50000', USER, { source: 'ios_shortcut', today: '2026-12-07' })).transactions[0];
      expect(simple.category).toBe('Кафе');
      expect(simple.assumptions).not.toContainEqual(expect.objectContaining({ kind: 'category' }));
      expect(openAI.analyzeInput).not.toHaveBeenCalled();

      const read = (await pipeline.execute('купил продукты в корзинке на 120 тысяч', USER, { source: 'ios_shortcut', today: '2026-12-07' }))
        .transactions[0];
      expect(openAI.analyzeInput).toHaveBeenCalledTimes(1);
      expect(read.category).toBe('Кафе');
      expect(read.assumptions).not.toContainEqual(expect.objectContaining({ kind: 'category' }));
    });
  });

  describe('a phrase learns the shop and the person (#926)', () => {
    const USER = 'user-phrase-shop';
    const today = { source: 'ios_shortcut' as const, today: '2026-12-11' };
    let openAI: { analyzeInput: jest.Mock; categoryOfMerchant: jest.Mock };
    let pipeline: ProcessTextInputUseCase;

    beforeEach(() => {
      openAI = { analyzeInput: jest.fn(), categoryOfMerchant: jest.fn() };
      const history = confirmedRecordsFrom(
        (userId, limit) => records.repository.findByUserId(userId, limit), userId => records.catalog.listForUser(userId)
      );
      pipeline = new ProcessTextInputUseCase(
        openAI as unknown as TranscriptionService, records.create, records.catalog, undefined, undefined, rules, history
      );
    });

    it('«Korzinka продукты» is Korzinka: the rule made from it finds «Korzinka 40000»; the word beats the rule', async () => {
      const first = (await pipeline.execute('Korzinka продукты 186400', USER, today)).transactions[0];
      expect(first.category).toBe('Продукты');
      expect(first.merchant).toBe('Korzinka');

      const cafe = await categoryId(USER, 'Кафе');
      expect((await rules.put(USER, { merchant: first.merchant!, categoryId: cafe })).success).toBe(true);
      const next = (await pipeline.execute('Korzinka 40000', USER, today)).transactions[0];
      expect(next.category).toBe('Кафе');
      expect(openAI.analyzeInput).not.toHaveBeenCalled();

      // The person's own word stays theirs
      expect((await pipeline.execute('Korzinka продукты 20000', USER, today)).transactions[0].category).toBe('Продукты');
    });

    it('a category changed by hand is where the next «кофе» goes, without the AI and without «?»', async () => {
      const first = (await pipeline.execute('кофе 25000', USER, today)).transactions[0];
      expect(first.category).toBe('Кафе');
      await records.repository.update(first.id, { categoryId: await categoryId(USER, 'Продукты') });

      const next = (await pipeline.execute('кофе 30000', USER, today)).transactions[0];
      expect(next.categoryId).toBe(await categoryId(USER, 'Продукты'));
      expect(next.category).toBe('Продукты');
      expect(next.assumptions).not.toContainEqual(expect.objectContaining({ kind: 'category' }));
      expect(next.needsReview).toBe(false);
      expect(openAI.analyzeInput).not.toHaveBeenCalled();
    });

  });
});
