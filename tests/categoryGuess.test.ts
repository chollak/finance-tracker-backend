import fs from 'fs';
import os from 'os';
import path from 'path';
import { ProcessTextInputUseCase } from '../src/modules/voiceProcessing/application/processTextInput';
import { ProcessVoiceInputUseCase } from '../src/modules/voiceProcessing/application/processVoiceInput';
import { TranscriptionService } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { categoryNamedBy, categoryNamedIn, LearnedCategoryWords, namingWordsOf, recordWordsOf } from '../src/modules/voiceProcessing/domain/categoryGuess';
import { TransactionLearningService } from '../src/shared/application/learning/transactionLearning';
import { buildCaptureAck } from '../src/modules/quickCapture/application/buildCaptureAck';
import { toCapturedTransaction } from '../src/modules/quickCapture/application/toCapturedTransaction';
import { CreateCategoryUseCase, UpdateCategoryUseCase } from '../src/modules/category/application/categoryUseCases';
import { SqliteCategoryRepository } from '../src/modules/category/infrastructure/SqliteCategoryRepository';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { recordsOn } from './helpers/records';

// ffmpeg is faked: a real one on fake audio is one more process per voice test (#295)
jest.mock('child_process', () => jest.requireActual('./helpers/fakeFfmpeg').childProcessWithFakeFfmpeg());

/**
 * FT-138, decision of 2026-10-20: «?» on a category only when no word of the record names it — by the user's
 * name of it, by a word of the category dictionary, or by a word a learned pattern ties to it. So the AI's own
 * choice is a guess, and so is «Другое» for a word a text path did not recognise (decided on review); one the
 * record's kind sets on a fast path (a transfer) is not.
 */

const CAFE = { name: 'Кафе', type: 'expense' as const, presetKey: 'cafe' };
const GROCERIES = { name: 'Продукты', type: 'expense' as const, presetKey: 'groceries' };
const FREELANCE = { name: 'Фриланс', type: 'income' as const, presetKey: 'freelance' };
const HOME = { name: 'Дом', type: 'expense' as const, presetKey: 'home' };
const TRANSPORT = { name: 'Транспорт', type: 'expense' as const, presetKey: 'transport' };
const OTHER = { name: 'Другое', type: 'expense' as const, presetKey: 'other' };
const SEED = path.join(__dirname, '..', 'data', 'patterns.seed.json');

describe('whether the words name the category (FT-138)', () => {
  it('the user’s own name of the category, in any case and with «ё» as «е»', () => {
    expect(categoryNamedIn('обед в кафе', CAFE)).toBe(true);
    expect(categoryNamedIn('КАФЕ у дома', CAFE)).toBe(true);
    expect(categoryNamedIn('ужин', { name: 'Ёлка', type: 'expense', presetKey: null })).toBe(false);
    expect(categoryNamedIn('елка на новый год', { name: 'Ёлка', type: 'expense', presetKey: null })).toBe(true);
  });

  it('a word of the dictionary of its starter category, also with another ending', () => {
    expect(categoryNamedIn('кофе', CAFE)).toBe(true);
    expect(categoryNamedIn('обедали с коллегами', CAFE)).toBe(true);
    expect(categoryNamedIn('купил продуктов на неделю', GROCERIES)).toBe(true);
    expect(categoryNamedIn('фриланс за лендинг', FREELANCE)).toBe(true);
  });

  it('a renamed starter category keeps its dictionary', () => {
    expect(categoryNamedIn('кофе с собой', { ...CAFE, name: 'Кофейни' })).toBe(true);
  });

  it('another ending is a short one: an inflection, not another word', () => {
    expect(categoryNamedIn('с продуктами', GROCERIES)).toBe(true);
    expect(categoryNamedIn('в аптеках', { name: 'Здоровье', type: 'expense', presetKey: 'health' })).toBe(true);
    // «обед|енный», «аптек|арский» are other words
    expect(categoryNamedIn('обеденный перерыв', CAFE)).toBe(false);
    expect(categoryNamedIn('аптекарский', { name: 'Здоровье', type: 'expense', presetKey: 'health' })).toBe(false);
  });

  it('a dictionary word whose stem starts an everyday word of another meaning counts only as written', () => {
    // «оплата» (old «Счета», now «Дом») is not «оплатил», «дорога» (Транспорт) is not «дорого»
    expect(categoryNamedIn('оплатил садик 500к.', HOME)).toBe(false);
    expect(categoryNamedIn('дорого вышло 100к.', TRANSPORT)).toBe(false);
    expect(categoryNamedIn('дорогой ужин 300к', TRANSPORT)).toBe(false);
    expect(categoryNamedIn('перевёл другу 500к', OTHER)).toBe(false);
    expect(categoryNamedIn('обменял 100$ по курсу 12 700', OTHER)).toBe(false);
    // as written they still name their category
    expect(categoryNamedIn('оплата за садик 500к', HOME)).toBe(true);
    expect(categoryNamedIn('дорога до Самарканда 200к', TRANSPORT)).toBe(true);
    expect(categoryNamedIn('курсы английского 900к', OTHER)).toBe(true);
  });

  it('a word only inside another word does not count', () => {
    // «чай» of the coffee dictionary is not in «случайно», «вода» of home bills is not in «водитель»
    expect(categoryNamedIn('случайно', CAFE)).toBe(false);
    expect(categoryNamedIn('водитель', { name: 'Дом', type: 'expense', presetKey: 'home' })).toBe(false);
    expect(categoryNamedIn('вода и свет', { name: 'Дом', type: 'expense', presetKey: 'home' })).toBe(true);
  });

  it('a word a learned pattern ties to the category', () => {
    expect(categoryNamedIn('uzum', { name: 'Покупки', type: 'expense', presetKey: 'shopping' })).toBe(false);
    expect(categoryNamedIn('uzum', { name: 'Покупки', type: 'expense', presetKey: 'shopping' }, ['uzum'])).toBe(true);
  });

  it('words that point at another category do not name this one', () => {
    expect(categoryNamedIn('за лендинг', FREELANCE)).toBe(false);
    expect(categoryNamedIn('такси до работы', CAFE)).toBe(false);
  });
});

describe('the one category a label names (FT-143, a payment’s merchant in FT-176)', () => {
  const MY_COFFEE = { name: 'Кофе', type: 'expense' as const, presetKey: null };

  it('is the user’s own category of that whole name first, before the dictionary', () => {
    expect(categoryNamedBy('кофе', [CAFE, MY_COFFEE], new Map())).toEqual(MY_COFFEE);
  });

  it('is the category the dictionary names by a word', () => {
    expect(categoryNamedBy('EVOS CHILONZOR', [CAFE, GROCERIES, TRANSPORT], new Map())).toEqual(CAFE);
  });

  it('is the category a learned word ties to, when nothing else names one', () => {
    const learned = new Map([['groceries', ['korzinka']]]);

    expect(categoryNamedBy('KORZINKA 24', [CAFE, GROCERIES], learned)).toEqual(GROCERIES);
    expect(categoryNamedBy('KORZINKA 24', [CAFE, GROCERIES], new Map())).toBeNull();
  });

  it('is none when the words name two categories, or only an income one', () => {
    expect(categoryNamedBy('кофе и такси', [CAFE, TRANSPORT], new Map())).toBeNull();
    expect(categoryNamedBy('фриланс', [FREELANCE, CAFE], new Map())).toBeNull();
  });
});

describe('the words of one record in a phrase of several (FT-138)', () => {
  it('are the phrase’s words the AI’s note or merchant has, also with another ending', () => {
    expect(recordWordsOf('купил продуктов на 50к и такси 20к', { description: 'продукты' }, 2)).toBe('продуктов');
    expect(recordWordsOf('такси 20к и самокат 15к', { description: 'Такси', merchant: 'Yandex Go' }, 2)).toBe('такси');
    expect(recordWordsOf('uzum 180к и такси 20к', { description: 'Покупки на Uzum', merchant: 'Uzum' }, 2)).toBe('uzum');
  });

  it('a phrase of one record is all its own', () => {
    expect(recordWordsOf('купил продуктов на 50к', { description: 'Продукты' }, 1)).toBe('купил продуктов на 50к');
  });
});

describe('which learned words name a category (FT-138 review)', () => {
  it('a keyword of a category pattern, but not a generic word, a short word or one with digits', () => {
    const words = namingWordsOf({
      categories: [{ key: 'cafe', keywords: ['купила', 'шаурму,', 'деньгами', 'вчера', 'для', '25к', 'на', 'потратил'] }],
      merchants: [],
    });

    expect(words.get('cafe')).toEqual(['шаурму']);
  });

  it('not a legal form an older correction taught: «ooo», «ytt», «ятт», «duk» (FT-208)', () => {
    const words = namingWordsOf({
      categories: [{ key: 'cafe', keywords: ['ooo', 'ytt', 'ятт', 'duk', 'zzqx'] }],
      merchants: [],
    });

    expect(words.get('cafe')).toEqual(['zzqx']);
  });

  it('not a word the patterns of two categories share', () => {
    const words = namingWordsOf({
      categories: [
        { key: 'cafe', keywords: ['самса', 'чиланзар'] },
        { key: 'transport', keywords: ['метан', 'чиланзар'] },
      ],
      merchants: [],
    });

    expect(words.get('cafe')).toEqual(['самса']);
    expect(words.get('transport')).toEqual(['метан']);
  });

  it('every merchant alias with a category, but not a bare number', () => {
    const words = namingWordsOf({
      categories: [],
      merchants: [{ key: 'shopping', aliases: ['uzum market', '1234'] }],
    });

    expect(words.get('shopping')).toEqual(['uzum market']);
  });
});

describe('learned words for the guess rule (FT-138)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'learned-words-'));
    fs.mkdirSync(path.join(tempDir, 'data'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('are the patterns the AI prompt shows, by starter key: keywords and merchant aliases, without bare numbers', async () => {
    fs.writeFileSync(path.join(tempDir, 'data', 'patterns.seed.json'), JSON.stringify({
      categories: [
        { keywords: ['evos', '25000'], category: 'restaurants', confidence: 0.8, usageCount: 2 },
        { keywords: ['once'], category: 'shopping', confidence: 0.6, usageCount: 1 },
      ],
      merchants: [
        { aliases: ['uzum market', 'узум'], normalizedName: 'Uzum', category: 'shopping', usageCount: 3 },
      ],
    }));

    const words = await new TransactionLearningService(tempDir).learnedCategoryWords();

    // «restaurants» of before FT-099 is the starter «cafe» now
    expect(words.get('cafe')).toEqual(['evos']);
    // a pattern used once is not shown to the AI, so it does not count either
    expect(words.get('shopping')).toEqual(['uzum market', 'узум']);
  });

  it('leave out a legal form corrections taught before FT-208: «ytt» counted twice gives no category', async () => {
    fs.writeFileSync(path.join(tempDir, 'data', 'patterns.seed.json'), JSON.stringify({
      categories: [],
      merchants: [],
      words: [
        { word: 'ytt', category: 'cafe', uses: 2 },
        { word: 'zzqx', category: 'cafe', uses: 2 },
      ],
    }));

    expect((await new TransactionLearningService(tempDir).learnedCategoryWords()).get('cafe')).toEqual(['zzqx']);
  });

  it('are empty without patterns', async () => {
    expect((await new TransactionLearningService(tempDir).learnedCategoryWords()).size).toBe(0);
  });

  it('from the shipped seed: «потратил», «деньги», «купил» name nothing, «evos» and «заправился» do', async () => {
    fs.copyFileSync(SEED, path.join(tempDir, 'data', 'patterns.seed.json'));

    const words = await new TransactionLearningService(tempDir).learnedCategoryWords();

    expect(words.get('cafe')).toEqual(['evos', 'maxway']);
    // A bare «yandex» is not taught as transport (FT-150)
    expect(words.get('transport')).toEqual(['заправился', 'азс', 'такси']);
  });
});

describe('the category guess of a capture (FT-138)', () => {
  let db: TestDatabase;
  let records: ReturnType<typeof recordsOn>;
  let openAI: jest.Mocked<Pick<TranscriptionService, 'analyzeInput' | 'transcribe'>>;
  let learned: LearnedCategoryWords & { learnedCategoryWords: jest.Mock };
  let capture: ProcessTextInputUseCase;

  const guessOf = (assumptions: { kind: string }[] | undefined) => assumptions?.find(a => a.kind === 'category');

  const migrated = prepareDatabaseOnce();

  beforeEach(async () => {
    db = await migrated.open();
    records = recordsOn(db.dataSource);
    openAI = { analyzeInput: jest.fn(), transcribe: jest.fn() };
    learned = { learnedCategoryWords: jest.fn().mockResolvedValue(new Map()) };
    capture = new ProcessTextInputUseCase(openAI as unknown as TranscriptionService, records.create, undefined, records.catalog, learned);
  });

  afterEach(async () => {
    await db.close();
  });

  describe('without the AI', () => {
    it('a dictionary word («такси», «кофе») gives the category — no guess', async () => {
      const taxi = await capture.execute('такси 18000', 'user-1', { source: 'miniapp' });
      const coffee = await capture.execute('кофе 45', 'user-1', { source: 'miniapp' });

      expect(openAI.analyzeInput).not.toHaveBeenCalled();
      expect(taxi.transactions[0].category).toBe('Транспорт');
      expect(guessOf(taxi.transactions[0].assumptions)).toBeUndefined();
      expect(coffee.transactions[0].category).toBe('Кафе');
      expect(coffee.transactions[0].assumptions).toEqual([
        { kind: 'thousands', written: '45', amount: 45000 },
        { kind: 'account', name: 'Карта', reason: 'default' },
      ]);
    });

    it('a word the dictionary does not know lands in «Другое» as a guess when the AI cannot read it (decided on review)', async () => {
      openAI.analyzeInput.mockRejectedValue(new Error('401 Incorrect API key'));

      const result = await capture.execute('стрижка 50000', 'user-1', { source: 'miniapp' });

      expect(openAI.analyzeInput).toHaveBeenCalledTimes(1);
      expect(result.transactions[0].category).toBe('Другое');
      expect(guessOf(result.transactions[0].assumptions)).toEqual({ kind: 'category', name: 'Другое' });
    });

    it('«Другое» the dictionary gives is not a guess («кино» was «Развлечения»)', async () => {
      const result = await capture.execute('кино 80000', 'user-1', { source: 'miniapp' });

      expect(openAI.analyzeInput).not.toHaveBeenCalled();
      expect(result.transactions[0].category).toBe('Другое');
      expect(guessOf(result.transactions[0].assumptions)).toBeUndefined();
    });

    it('a transfer goes to «Другое» by its kind — no guess', async () => {
      const result = await capture.execute('перевел 500000 на Alif', 'user-1', { source: 'miniapp' });

      expect(openAI.analyzeInput).not.toHaveBeenCalled();
      expect(result.transactions[0]).toEqual(expect.objectContaining({ category: 'Другое', semanticType: 'own_transfer' }));
      expect(guessOf(result.transactions[0].assumptions)).toBeUndefined();
    });
  });

  describe('the text fast path takes a label only when its words name one category (FT-143)', () => {
    const answer = (category: string, description: string, extra: Record<string, unknown> = {}) => ({
      transactions: [{ intent: 'transaction' as const, amount: 1, category, type: 'expense' as const, description, date: '2026-10-21', ...extra }],
      debts: [],
    });

    it('a label of several words with a dictionary word — the board’s «обед с командой 145к» is «Кафе», no AI, no guess', async () => {
      const result = await capture.execute('обед с командой 145к', 'user-1', { source: 'miniapp' });

      expect(openAI.analyzeInput).not.toHaveBeenCalled();
      expect(result.transactions[0]).toEqual(expect.objectContaining({ category: 'Кафе', amount: 145000, description: 'обед с командой' }));
      expect(guessOf(result.transactions[0].assumptions)).toBeUndefined();
    });

    it('a word the dictionary does not know goes to the AI — «стрижка 50000», «наушники 55$»', async () => {
      openAI.analyzeInput
        .mockResolvedValueOnce(answer('Другое', 'стрижка', { amount: 50000 }))
        .mockResolvedValueOnce(answer('Покупки', 'наушники', { amount: 55, currency: 'USD' }));

      const haircut = await capture.execute('стрижка 50000', 'user-1', { source: 'miniapp' });
      const headphones = await capture.execute('наушники 55$', 'user-1', { source: 'miniapp' });

      expect(openAI.analyzeInput.mock.calls.map(([text]) => text)).toEqual(['стрижка 50000', 'наушники 55$']);
      expect(haircut.transactions[0].category).toBe('Другое');
      expect(headphones.transactions[0]).toEqual(expect.objectContaining({ category: 'Покупки', currency: 'USD' }));
      expect(guessOf(headphones.transactions[0].assumptions)).toEqual({ kind: 'category', name: 'Покупки' });
    });

    it('a label whose words name two categories goes to the AI', async () => {
      openAI.analyzeInput.mockResolvedValue(answer('Продукты', 'кофе продукты', { amount: 50000 }));

      const result = await capture.execute('кофе продукты 50000', 'user-1', { source: 'miniapp' });

      expect(openAI.analyzeInput).toHaveBeenCalledTimes(1);
      expect(result.transactions[0].category).toBe('Продукты');
    });

    it('a learned word gives the category on the fast path', async () => {
      learned.learnedCategoryWords.mockResolvedValue(new Map([['groceries', ['korzinka']]]));

      const result = await capture.execute('korzinka 120000', 'user-1', { source: 'miniapp' });

      expect(openAI.analyzeInput).not.toHaveBeenCalled();
      expect(result.transactions[0].category).toBe('Продукты');
      expect(guessOf(result.transactions[0].assumptions)).toBeUndefined();
    });

    it('the user’s own category by its name of several words', async () => {
      const created = await new CreateCategoryUseCase(records.catalog, new SqliteCategoryRepository(db.dataSource))
        .execute({ userId: 'user-1', body: { type: 'expense', name: 'Салон красоты', color: 'peach' } });
      expect(created.success).toBe(true);

      const result = await capture.execute('салон красоты 200000', 'user-1', { source: 'miniapp' });

      expect(openAI.analyzeInput).not.toHaveBeenCalled();
      expect(result.transactions[0].category).toBe('Салон красоты');
    });

    it('the user’s own category named like a dictionary word wins by its name — «кофе» is their «Кофе», not «Кафе»', async () => {
      const created = await new CreateCategoryUseCase(records.catalog, new SqliteCategoryRepository(db.dataSource))
        .execute({ userId: 'user-1', body: { type: 'expense', name: 'Кофе', color: 'peach' } });
      expect(created.success).toBe(true);

      const result = await capture.execute('кофе 25000', 'user-1', { source: 'miniapp' });

      expect(openAI.analyzeInput).not.toHaveBeenCalled();
      expect(result.transactions[0].category).toBe('Кофе');
    });

    it('a learned word does not outvote the dictionary: «кофе» learned for «Продукты» stays «Кафе»', async () => {
      learned.learnedCategoryWords.mockResolvedValue(new Map([['groceries', ['кофе', 'зернах']]]));

      const result = await capture.execute('кофе 25000', 'user-1', { source: 'miniapp' });

      expect(openAI.analyzeInput).not.toHaveBeenCalled();
      expect(result.transactions[0].category).toBe('Кафе');
    });

    it('a hidden category is not chosen: its word goes to the AI', async () => {
      const repository = new SqliteCategoryRepository(db.dataSource);
      const cafe = (await records.catalog.listForUser('user-1')).find(category => category.presetKey === 'cafe')!;
      await new UpdateCategoryUseCase(records.catalog, repository)
        .execute({ userId: 'user-1', categoryId: cafe.id, body: { isHidden: true } });
      openAI.analyzeInput.mockResolvedValue(answer('Другое', 'кофе', { amount: 25000 }));

      await capture.execute('кофе 25000', 'user-1', { source: 'miniapp' });

      expect(openAI.analyzeInput).toHaveBeenCalledTimes(1);
    });

    it('an AI answer without records keeps the simple reading: the record is not lost', async () => {
      openAI.analyzeInput.mockResolvedValue({ transactions: [], debts: [] });

      const result = await capture.execute('стрижка 50000', 'user-1', { source: 'miniapp' });

      expect(result.transactions).toEqual([expect.objectContaining({ category: 'Другое', amount: 50000 })]);
      expect(guessOf(result.transactions[0].assumptions)).toEqual({ kind: 'category', name: 'Другое' });
    });

    it('a phrase that is not a simple label still fails when the AI does', async () => {
      openAI.analyzeInput.mockRejectedValue(new Error('401 Incorrect API key'));

      await expect(capture.execute('кофе 25к и такси 18к', 'user-1', { source: 'miniapp' })).rejects.toThrow('401');
    });
  });

  describe('when the AI reads the phrase', () => {
    it('only the category the AI chose itself is a guess — the board’s phrase', async () => {
      openAI.analyzeInput.mockResolvedValue({
        transactions: [
          { intent: 'transaction', amount: 25000, category: 'Кафе', type: 'expense', description: 'кофе', date: '2026-10-14' },
          { intent: 'transaction', amount: 18000, category: 'Транспорт', type: 'expense', description: 'такси до работы', date: '2026-10-14' },
          { intent: 'transaction', amount: 300, currency: 'USD', category: 'Фриланс', type: 'income', description: 'за лендинг', date: '2026-10-13' },
        ],
        debts: [],
      });

      const result = await capture.execute('кофе 25к, такси до работы 18 тысяч наличными, вчера пришло 300 долларов за лендинг', 'user-1', { source: 'miniapp' });

      expect(result.transactions.map(t => [t.category, guessOf(t.assumptions)])).toEqual([
        ['Кафе', undefined],
        ['Транспорт', undefined],
        ['Фриланс', { kind: 'category', name: 'Фриланс' }],
      ]);
    });

    it('in a phrase of several records each record is judged by its own words', async () => {
      openAI.analyzeInput.mockResolvedValue({
        transactions: [
          { intent: 'transaction', amount: 20000, category: 'Транспорт', type: 'expense', description: 'такси', date: '2026-10-14' },
          { intent: 'transaction', amount: 15000, category: 'Транспорт', type: 'expense', description: 'самокат', date: '2026-10-14' },
        ],
        debts: [],
      });

      const result = await capture.execute('такси 20к и самокат 15к', 'user-1', { source: 'miniapp' });

      expect(guessOf(result.transactions[0].assumptions)).toBeUndefined();
      expect(guessOf(result.transactions[1].assumptions)).toEqual({ kind: 'category', name: 'Транспорт' });
    });

    it('a record’s note with another ending than the phrase still gives the phrase’s word', async () => {
      openAI.analyzeInput.mockResolvedValue({
        transactions: [
          { intent: 'transaction', amount: 50000, category: 'Продукты', type: 'expense', description: 'продукты', date: '2026-10-14' },
          { intent: 'transaction', amount: 20000, category: 'Транспорт', type: 'expense', description: 'такси', date: '2026-10-14' },
        ],
        debts: [],
      });

      const result = await capture.execute('купил продуктов на 50к и такси 20к', 'user-1', { source: 'miniapp' });

      expect(result.transactions.map(t => guessOf(t.assumptions))).toEqual([undefined, undefined]);
    });

    it('a word the AI wrote into its note but the phrase does not have does not count', async () => {
      openAI.analyzeInput.mockResolvedValue({
        transactions: [
          { intent: 'transaction', amount: 180000, category: 'Покупки', type: 'expense', description: 'Покупки на Uzum', merchant: 'Uzum', date: '2026-10-14' },
          { intent: 'transaction', amount: 20000, category: 'Транспорт', type: 'expense', description: 'такси', date: '2026-10-14' },
        ],
        debts: [],
      });

      const result = await capture.execute('uzum 180к и такси 20к', 'user-1', { source: 'miniapp' });

      expect(guessOf(result.transactions[0].assumptions)).toEqual({ kind: 'category', name: 'Покупки' });
    });

    it('a learned pattern gives the category — no guess', async () => {
      openAI.analyzeInput.mockResolvedValue({
        transactions: [{ intent: 'transaction', amount: 180000, category: 'Покупки', type: 'expense', merchant: 'Uzum', date: '2026-10-14' }],
        debts: [],
      });

      const before = await capture.execute('заказал на Uzum. 180 000', 'user-1', { source: 'miniapp' });
      learned.learnedCategoryWords.mockResolvedValue(new Map([['shopping', ['uzum']]]));
      const after = await capture.execute('заказал на Uzum. 180 000', 'user-1', { source: 'miniapp' });

      expect(guessOf(before.transactions[0].assumptions)).toEqual({ kind: 'category', name: 'Покупки' });
      expect(guessOf(after.transactions[0].assumptions)).toBeUndefined();
    });

    it('learned words that cannot be read do not stop the capture; the AI’s choice stays a guess', async () => {
      openAI.analyzeInput.mockResolvedValue({
        transactions: [{ intent: 'transaction', amount: 180000, category: 'Покупки', type: 'expense', merchant: 'Uzum', date: '2026-10-14' }],
        debts: [],
      });
      learned.learnedCategoryWords.mockRejectedValue(new Error('disk'));

      const result = await capture.execute('заказал на Uzum. 180 000', 'user-1', { source: 'miniapp' });

      expect(result.transactions).toHaveLength(1);
      expect(guessOf(result.transactions[0].assumptions)).toEqual({ kind: 'category', name: 'Покупки' });
    });
  });

  describe('with the shipped learned patterns (FT-138 review)', () => {
    let tempDir: string;

    const answer = (category: string) => openAI.analyzeInput.mockResolvedValue({
      transactions: [{ intent: 'transaction', amount: 35000, category, type: 'expense', date: '2026-10-14' }],
      debts: [],
    });

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shipped-patterns-'));
      fs.mkdirSync(path.join(tempDir, 'data'), { recursive: true });
      fs.copyFileSync(SEED, path.join(tempDir, 'data', 'patterns.seed.json'));
      capture = new ProcessTextInputUseCase(openAI as unknown as TranscriptionService, records.create, undefined, records.catalog, new TransactionLearningService(tempDir));
    });

    afterEach(() => {
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('«купил» of the seed does not name «Кафе»: the AI’s choice stays a guess', async () => {
      answer('Кафе');
      const shawarma = await capture.execute('купил шаурму 35к', 'user-1', { source: 'miniapp' });
      const ordered = await capture.execute('заказал шаурму 35к.', 'user-1', { source: 'miniapp' });

      expect(openAI.analyzeInput).toHaveBeenCalledTimes(2);
      expect(guessOf(shawarma.transactions[0].assumptions)).toEqual({ kind: 'category', name: 'Кафе' });
      expect(guessOf(ordered.transactions[0].assumptions)).toEqual({ kind: 'category', name: 'Кафе' });
    });

    it('a word of the seed that points at a category still gives it', async () => {
      answer('Транспорт');
      const result = await capture.execute('заправился на 200к.', 'user-1', { source: 'miniapp' });

      expect(openAI.analyzeInput).toHaveBeenCalled();
      expect(guessOf(result.transactions[0].assumptions)).toBeUndefined();
    });

    it('a learned merchant alias gives the category; «evos» too', async () => {
      const seed = JSON.parse(fs.readFileSync(SEED, 'utf-8'));
      fs.writeFileSync(path.join(tempDir, 'data', 'patterns.seed.json'), JSON.stringify({
        ...seed,
        merchants: [{ aliases: ['oqtepa'], normalizedName: 'Oqtepa Lavash', category: 'cafe', usageCount: 2 }],
      }));
      answer('Кафе');

      const oqtepa = await capture.execute('купил в oqtepa 35к', 'user-1', { source: 'miniapp' });
      const evos = await capture.execute('купил в evos 35к', 'user-1', { source: 'miniapp' });

      expect(guessOf(oqtepa.transactions[0].assumptions)).toBeUndefined();
      expect(guessOf(evos.transactions[0].assumptions)).toBeUndefined();
    });
  });

  describe('by voice (always the AI)', () => {
    const filePath = path.join(os.tmpdir(), `ft138-voice-${process.pid}.ogg`);

    beforeEach(() => {
      fs.writeFileSync(filePath, 'fake audio');
    });

    afterEach(() => {
      fs.rmSync(filePath, { force: true });
      fs.rmSync(`${filePath}.mp3`, { force: true });
    });

    it('follows the same rule as text', async () => {
      const voice = new ProcessVoiceInputUseCase(openAI as unknown as TranscriptionService, records.create, undefined, records.catalog, learned);
      openAI.transcribe.mockResolvedValue('кофе и круассан на сорок пять тысяч, ещё заказал на узум за сто восемьдесят');
      openAI.analyzeInput.mockResolvedValue({
        transactions: [
          { intent: 'transaction', amount: 45000, category: 'Кафе', type: 'expense', description: 'кофе и круассан', date: '2026-10-14' },
          { intent: 'transaction', amount: 180000, category: 'Покупки', type: 'expense', description: 'заказал на узум', date: '2026-10-14' },
        ],
        debts: [],
      });

      const result = await voice.execute({ filePath, userId: 'user-1', source: 'telegram' });

      expect(result.transactions.map(t => guessOf(t.assumptions))).toEqual([
        undefined,
        { kind: 'category', name: 'Покупки' },
      ]);
    });
  });

  describe('in the bot', () => {
    it('the confirmation marks the guessed category with «?», and only it', async () => {
      openAI.analyzeInput.mockResolvedValue({
        transactions: [
          { intent: 'transaction', amount: 180000, category: 'Покупки', type: 'expense', description: 'Uzum', date: '2026-10-14' },
          { intent: 'transaction', amount: 20000, category: 'Транспорт', type: 'expense', description: 'такси до работы', date: '2026-10-14' },
        ],
        debts: [],
      });

      const result = await capture.execute('uzum 180к и такси до работы 20к', 'user-1', { source: 'miniapp' });
      // The bot sends one confirmation per record (sendCaptureResponse)
      const [uzum, taxi] = result.transactions.map(t => buildCaptureAck([toCapturedTransaction(t)], { today: '2026-10-14' }).summary);

      expect(uzum).toBe('Uzum · 180 000 сум · Покупки?');
      expect(taxi).toBe('Такси до работы · 20 000 сум · Транспорт');
    });
  });
});
