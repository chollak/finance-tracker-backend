import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  TransactionLearningService,
  migrateLearningData,
  migratePatterns,
} from '../src/shared/application/learning/transactionLearning';

describe('TransactionLearningService runtime data policy', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'learning-policy-'));
    fs.mkdirSync(path.join(tempDir, 'data'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('loads prompt patterns from tracked seed file when runtime patterns file is absent', async () => {
    fs.writeFileSync(
      path.join(tempDir, 'data', 'patterns.seed.json'),
      JSON.stringify({
        categories: [
          { keywords: ['evos'], category: 'restaurants', confidence: 0.8, usageCount: 2 }
        ],
        merchants: []
      })
    );

    const service = new TransactionLearningService(tempDir);

    const enhancedPrompt = await service.getEnhancedPrompts('BASE PROMPT');

    expect(enhancedPrompt).toContain('BASE PROMPT');
    expect(enhancedPrompt).toContain('evos');
    // The old static id is shown as the starter category it moved into (FT-099)
    expect(enhancedPrompt).toContain('"evos" → Кафе');
    expect(fs.existsSync(path.join(tempDir, 'data', 'patterns.json'))).toBe(false);
  });

  it('creates ignored runtime learning files from tracked seed data when learning a lesson', async () => {
    fs.writeFileSync(
      path.join(tempDir, 'data', 'learning-data.seed.json'),
      JSON.stringify([
        {
          originalText: 'seed text',
          originalParsing: { amount: 0, category: 'other', type: 'expense', confidence: 0.3 },
          userCorrection: { category: 'restaurants' },
          userId: 'system-seed',
          timestamp: '2026-01-01T00:00:00.000Z',
          confidence: 0.3
        }
      ])
    );
    fs.writeFileSync(
      path.join(tempDir, 'data', 'patterns.seed.json'),
      JSON.stringify({ categories: [], merchants: [] })
    );

    const service = new TransactionLearningService(tempDir);

    await service.learnCategory({
      kind: 'merchant', recordId: 'r1', userId: 'user-1', presetKey: 'cafe',
      originalParsing: { amount: 0, category: 'other', type: 'expense', confidence: 0.3 }, merchant: 'evos',
    });

    // Written as the user's own files; the seed and the shared files stay as they are (#758)
    const learningData = JSON.parse(fs.readFileSync(path.join(tempDir, 'data', 'learning', 'user-1', 'learning-data.json'), 'utf-8'));
    const patterns = JSON.parse(fs.readFileSync(path.join(tempDir, 'data', 'learning', 'user-1', 'patterns.json'), 'utf-8'));
    expect(fs.existsSync(path.join(tempDir, 'data', 'patterns.json'))).toBe(false);

    expect(learningData).toHaveLength(2);
    expect(learningData[0].userId).toBe('system-seed');
    expect(learningData[1].userId).toBe('user-1');
    expect(patterns.merchants[0]).toMatchObject({ normalizedName: 'evos', category: 'cafe' });
  });

  describe('categories after FT-099', () => {
    it('maps old static ids to starter keys and merges patterns that land on the same key', () => {
      const migrated = migratePatterns({
        categories: [
          { keywords: ['evos'], category: 'restaurants', confidence: 0.7, usageCount: 2 },
          { keywords: ['кофейня', 'evos'], category: 'coffee', confidence: 0.9, usageCount: 1 },
          { keywords: ['азс'], category: 'fuel', confidence: 0.7, usageCount: 1 },
          { keywords: ['премия'], category: 'bonus', confidence: 0.6, usageCount: 1 },
          { keywords: ['кино'], category: 'transport', confidence: 0.5, usageCount: 1 },
        ],
        merchants: [{ aliases: ['korzinka'], normalizedName: 'Korzinka', category: 'groceries', usageCount: 1 }],
      });

      expect(migrated.categories).toEqual([
        { keywords: ['evos', 'кофейня'], category: 'cafe', confidence: 0.9, usageCount: 3 },
        { keywords: ['азс', 'кино'], category: 'transport', confidence: 0.7, usageCount: 2 },
        { keywords: ['премия'], category: 'salary', confidence: 0.6, usageCount: 1 },
      ]);
      expect(migrated.merchants[0].category).toBe('groceries');
      // Already migrated data stays as it is
      expect(migratePatterns(migrated)).toEqual(migrated);
    });

    it('maps the categories in learning history', () => {
      const [entry] = migrateLearningData([{
        originalText: 'такси 18000',
        originalParsing: { amount: 18000, category: 'taxi', type: 'expense' },
        userCorrection: { category: 'entertainment' },
        userId: 'u',
        timestamp: '2026-10-16T00:00:00Z',
        confidence: 0.8,
      }]);
      expect(entry.originalParsing.category).toBe('transport');
      expect(entry.userCorrection.category).toBe('other');
    });

    it("shows patterns in the user's names and leaves out categories the user hid", async () => {
      fs.writeFileSync(
        path.join(tempDir, 'data', 'patterns.seed.json'),
        JSON.stringify({
          categories: [
            { keywords: ['evos'], category: 'cafe', confidence: 0.8, usageCount: 2 },
            { keywords: ['азс'], category: 'transport', confidence: 0.8, usageCount: 2 },
          ],
          merchants: [],
        })
      );
      const service = new TransactionLearningService(tempDir);

      // «Кафе» renamed to «Рестораны»; «Транспорт» hidden, so not among the names
      const prompt = await service.getEnhancedPrompts('BASE', new Map([['cafe', 'Рестораны']]));

      expect(prompt).toContain('"evos" → Рестораны');
      expect(prompt).not.toContain('азс');
    });
  });

  describe('lessons of a category correction (FT-184)', () => {
    const parsing = { amount: 25000, category: 'Покупки', type: 'expense' as const };
    const words = (recordId: string, presetKey: string, ...lessonWords: string[]) =>
      ({ kind: 'words' as const, recordId, userId: 'user-1', presetKey, originalParsing: parsing, words: lessonWords });
    const merchant = (recordId: string, presetKey: string, key: string) =>
      ({ kind: 'merchant' as const, recordId, userId: 'user-1', presetKey, originalParsing: parsing, merchant: key });
    const dataFile = (name: string) => path.join(tempDir, 'data', name);
    // The user's own files (#758)
    const ownFile = (name: string) => path.join(tempDir, 'data', 'learning', 'user-1', name);
    const readPatterns = () => JSON.parse(fs.readFileSync(ownFile('patterns.json'), 'utf-8'));
    const readHistory = () => JSON.parse(fs.readFileSync(ownFile('learning-data.json'), 'utf-8'));
    const seed = (categories: unknown[]) =>
      fs.writeFileSync(dataFile('patterns.seed.json'), JSON.stringify({ categories, merchants: [] }));

    it('a word gives its category as a guess after one lesson and for sure after two, counted per word', async () => {
      const service = new TransactionLearningService(tempDir);

      await service.learnCategory(words('r1', 'groceries', 'zzqx'));
      expect((await service.tentativeCategoryWords('user-1')).get('groceries')).toEqual(['zzqx']);
      expect((await service.learnedCategoryWords('user-1')).get('groceries')).toBeUndefined();

      // Another word's lesson for the same category does not count for «zzqx»
      await service.learnCategory(words('r2', 'groceries', 'wwpt'));
      expect((await service.learnedCategoryWords('user-1')).get('groceries')).toBeUndefined();

      await service.learnCategory(words('r3', 'groceries', 'zzqx'));
      expect((await service.learnedCategoryWords('user-1')).get('groceries')).toEqual(['zzqx']);
      expect((await service.tentativeCategoryWords('user-1')).get('groceries')).toEqual(['wwpt']);
      expect(readHistory()).toHaveLength(3);
      expect(readHistory()[0]).toMatchObject({ recordId: 'r1', userCorrection: { category: 'groceries' }, lessonWords: ['zzqx'] });
    });

    it('a word two categories were taught gives neither', async () => {
      const service = new TransactionLearningService(tempDir);

      for (const [recordId, key] of [['r1', 'groceries'], ['r2', 'groceries'], ['r3', 'shopping']]) {
        await service.learnCategory(words(recordId, key, 'zzqx'));
      }

      expect((await service.learnedCategoryWords('user-1')).get('groceries')).toBeUndefined();
      expect((await service.tentativeCategoryWords('user-1')).get('shopping')).toBeUndefined();
    });

    it('a lesson without words counts nothing', async () => {
      const service = new TransactionLearningService(tempDir);

      await service.learnCategory(words('r1', 'groceries'));
      await service.learnCategory(merchant('r2', 'groceries', ''));

      expect(fs.existsSync(ownFile('patterns.json'))).toBe(false);
      expect(fs.existsSync(ownFile('learning-data.json'))).toBe(false);
    });

    it('the seed keeps its own rule: a pattern counts from its second use, whatever the lessons of words do', async () => {
      seed([{ keywords: ['evos'], category: 'cafe', confidence: 0.8, usageCount: 2 }]);
      const service = new TransactionLearningService(tempDir);

      await service.learnCategory(words('r1', 'cafe', 'zzqx'));

      expect((await service.learnedCategoryWords('user-1')).get('cafe')).toEqual(['evos']);
      expect((await service.tentativeCategoryWords('user-1')).get('cafe')).toEqual(['zzqx']);
      expect(readPatterns().categories).toEqual([{ keywords: ['evos'], category: 'cafe', confidence: 0.8, usageCount: 2 }]);
    });

    it('a payment teaches its whole merchant at once; a later correction moves it', async () => {
      const service = new TransactionLearningService(tempDir);

      await service.learnCategory(merchant('r1', 'cafe', 'kkwq paynet uzcard'));
      expect((await service.learnedMerchants('user-1')).get('kkwq paynet uzcard')).toBe('cafe');
      expect((await service.learnedMerchants('user-1')).get('paynet mobile')).toBeUndefined();
      // Not a word of phrases
      expect((await service.learnedCategoryWords('user-1')).get('cafe')).toBeUndefined();
      expect((await service.tentativeCategoryWords('user-1')).get('cafe')).toBeUndefined();

      await service.learnCategory(merchant('r2', 'groceries', 'kkwq paynet uzcard'));
      expect((await service.learnedMerchants('user-1')).get('kkwq paynet uzcard')).toBe('groceries');
    });

    it('a merchant corrected into two categories counts from the latest one only, and is never a word of a label', async () => {
      const service = new TransactionLearningService(tempDir);

      // «PAYNET 0123» corrected to «Дом», «PAYNET 0456» to «Связь»
      await service.learnCategory(merchant('r1', 'home', 'paynet'));
      await service.learnCategory(merchant('r2', 'telecom', 'paynet'));

      expect((await service.learnedMerchants('user-1')).get('paynet')).toBe('telecom');
      expect(readPatterns().merchants).toEqual([{ aliases: ['paynet'], normalizedName: 'paynet', category: 'telecom', usageCount: 1, fromPayments: true }]);
      expect((await service.learnedCategoryWords('user-1')).get('telecom')).toBeUndefined();
    });

    it('a merchant corrected twice into one category is still found only whole: not a word of labels, not in the AI prompt', async () => {
      const service = new TransactionLearningService(tempDir);

      await service.learnCategory(merchant('r1', 'telecom', 'paynet'));
      await service.learnCategory(merchant('r2', 'telecom', 'paynet'));

      expect(readPatterns().merchants[0]).toMatchObject({ usageCount: 2 });
      expect((await service.learnedCategoryWords('user-1')).get('telecom')).toBeUndefined();
      expect(await service.getEnhancedPrompts('BASE', undefined, 'user-1')).not.toContain('paynet');
    });

    it('taking a merchant lesson back counts the latest category from the lessons left', async () => {
      const service = new TransactionLearningService(tempDir);
      await service.learnCategory(merchant('r1', 'home', 'paynet'));
      await service.learnCategory(merchant('r2', 'telecom', 'paynet'));
      await service.learnCategory(merchant('r3', 'telecom', 'paynet'));

      await service.unlearnRecord('r3', 'user-1');

      expect(readPatterns().merchants).toEqual([{ aliases: ['paynet'], normalizedName: 'paynet', category: 'telecom', usageCount: 1, fromPayments: true }]);
    });

    it('unlearning a record takes back exactly its lesson: the counts of its words, its merchant', async () => {
      const service = new TransactionLearningService(tempDir);
      await service.learnCategory(words('r1', 'groceries', 'zzqx', 'wwpt'));
      await service.learnCategory(words('r2', 'groceries', 'zzqx'));
      await service.learnCategory(merchant('r3', 'cafe', 'kkwq'));
      await service.learnCategory(merchant('r4', 'groceries', 'kkwq'));

      await service.unlearnRecord('r1', 'user-1');
      await service.unlearnRecord('r4', 'user-1');

      expect((await service.tentativeCategoryWords('user-1')).get('groceries')).toEqual(['zzqx']);
      expect((await service.learnedMerchants('user-1')).get('kkwq')).toBe('cafe');

      await service.unlearnRecord('r2', 'user-1');
      await service.unlearnRecord('r3', 'user-1');
      await service.unlearnRecord('r-never-taught', 'user-1');

      expect(readPatterns()).toMatchObject({ words: [], merchants: [] });
      expect(readHistory()).toEqual([]);
    });

    it('lessons learned at the same moment are all kept', async () => {
      const service = new TransactionLearningService(tempDir);
      const merchants = ['aaqx', 'bbqx', 'ccqx', 'ddqx', 'eeqx'];

      await Promise.all(merchants.map((word, index) => service.learnCategory(words(`r${index}`, 'groceries', word))));

      expect([...(await service.tentativeCategoryWords('user-1')).get('groceries')!].sort()).toEqual(merchants);
      expect(readHistory()).toHaveLength(5);
    });

    it.each(['patterns.json', 'learning-data.json'])('a broken %s is kept beside it before it is written anew', async name => {
      fs.mkdirSync(path.dirname(ownFile(name)), { recursive: true });
      fs.writeFileSync(ownFile(name), '{ not json');
      const service = new TransactionLearningService(tempDir);

      await service.learnCategory(words('r1', 'groceries', 'zzqx'));

      const kept = fs.readdirSync(path.dirname(ownFile(name))).filter(file => file.startsWith(`${name}.corrupt-`));
      expect(kept).toHaveLength(1);
      expect(fs.readFileSync(ownFile(kept[0]), 'utf-8')).toBe('{ not json');
      expect(() => JSON.parse(fs.readFileSync(ownFile(name), 'utf-8'))).not.toThrow();
    });

    it('the AI prompt shows a learned word only once it gives its category for sure', async () => {
      const service = new TransactionLearningService(tempDir);
      await service.learnCategory(words('r1', 'groceries', 'zzqx'));
      await service.learnCategory(words('r2', 'groceries', 'wwpt'));
      await service.learnCategory(words('r3', 'groceries', 'zzqx'));

      const prompt = await service.getEnhancedPrompts('BASE', undefined, 'user-1');

      expect(prompt).toContain('"zzqx" → Продукты');
      expect(prompt).not.toContain('wwpt');
    });
  });
});

describe('learned patterns are read once per phrase (#308)', () => {
  let tempDir: string;
  const patternsFile = () => path.join(tempDir, 'data', 'learning', 'user-1', 'patterns.json');
  const patternsWith = (keyword: string) => JSON.stringify({
    categories: [{ keywords: [keyword], category: 'groceries', confidence: 0.9, usageCount: 2 }],
    merchants: [{ aliases: ['korzinka'], normalizedName: 'Korzinka', category: 'groceries', usageCount: 2, fromPayments: true }],
  });
  const patternReads = (spy: jest.SpyInstance) =>
    spy.mock.calls.filter(([file]) => String(file).startsWith(patternsFile())).length;
  const lesson = { kind: 'words' as const, recordId: 'r1', userId: 'user-1', presetKey: 'groceries',
    originalParsing: { amount: 25000, category: 'Покупки', type: 'expense' as const }, words: ['zzqx'] };

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'learning-reads-'));
    fs.mkdirSync(path.join(tempDir, 'data', 'learning', 'user-1'), { recursive: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('reads the file once for the words, the guesses, the prompt and the merchants of a phrase', async () => {
    fs.writeFileSync(patternsFile(), patternsWith('zzqx'));
    const service = new TransactionLearningService(tempDir);
    const readFile = jest.spyOn(fs.promises, 'readFile');

    await service.learnedCategoryWords('user-1');
    await service.tentativeCategoryWords('user-1');
    expect(await service.getEnhancedPrompts('BASE', undefined, 'user-1')).toContain('"zzqx" → Продукты');
    expect((await service.learnedMerchants('user-1')).size).toBe(1);

    expect(patternReads(readFile)).toBe(1);
  });

  it('reads the file again once it changed', async () => {
    fs.writeFileSync(patternsFile(), patternsWith('zzqx'));
    const service = new TransactionLearningService(tempDir);
    expect(await service.getEnhancedPrompts('BASE', undefined, 'user-1')).toContain('zzqx');

    fs.writeFileSync(patternsFile(), patternsWith('wwptlong'));

    const prompt = await service.getEnhancedPrompts('BASE', undefined, 'user-1');
    expect(prompt).toContain('wwptlong');
    expect(prompt).not.toContain('zzqx');
  });

  it('sees its own lesson right after it is written', async () => {
    const service = new TransactionLearningService(tempDir);
    expect((await service.tentativeCategoryWords('user-1')).size).toBe(0);

    await service.learnCategory(lesson);

    expect((await service.tentativeCategoryWords('user-1')).get('groceries')).toEqual(['zzqx']);
  });
});

describe('each user learns for themselves (#758)', () => {
  let tempDir: string;
  const parsing = { amount: 25000, category: 'Покупки', type: 'expense' as const };
  const words = (userId: string, recordId: string, presetKey: string, ...lessonWords: string[]) =>
    ({ kind: 'words' as const, recordId, userId, presetKey, originalParsing: parsing, words: lessonWords });
  const merchant = (userId: string, recordId: string, presetKey: string, key: string) =>
    ({ kind: 'merchant' as const, recordId, userId, presetKey, originalParsing: parsing, merchant: key });
  const legacyFile = (name: string) => path.join(tempDir, 'data', name);

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'learning-per-user-'));
    fs.mkdirSync(path.join(tempDir, 'data'), { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('one user\'s words and merchants never reach another user\'s guesses, merchants or AI prompt', async () => {
    const service = new TransactionLearningService(tempDir);
    for (const recordId of ['r1', 'r2']) {
      await service.learnCategory(words('alice', recordId, 'groceries', 'zzqx'));
      await service.learnCategory(merchant('alice', `${recordId}m`, 'cafe', 'secretshop'));
    }

    expect((await service.learnedCategoryWords('alice')).get('groceries')).toEqual(['zzqx']);
    expect((await service.learnedMerchants('alice')).get('secretshop')).toBe('cafe');

    for (const reader of ['bob', undefined]) {
      expect((await service.learnedCategoryWords(reader)).size).toBe(0);
      expect((await service.tentativeCategoryWords(reader)).size).toBe(0);
      expect((await service.learnedMerchants(reader)).size).toBe(0);
      expect(await service.getEnhancedPrompts('BASE', undefined, reader)).not.toContain('zzqx');
    }
  });

  it('another user\'s correction of the same merchant does not move it', async () => {
    const service = new TransactionLearningService(tempDir);
    await service.learnCategory(merchant('alice', 'r1', 'cafe', 'paynet'));
    await service.learnCategory(merchant('bob', 'r2', 'telecom', 'paynet'));
    await service.unlearnRecord('r1', 'bob');

    expect((await service.learnedMerchants('alice')).get('paynet')).toBe('cafe');
    expect((await service.learnedMerchants('bob')).get('paynet')).toBe('telecom');
  });

  it('the shared files of before go to the user their history names, and to nobody else', async () => {
    fs.writeFileSync(legacyFile('patterns.json'), JSON.stringify({
      categories: [],
      merchants: [{ aliases: ['korzinka'], normalizedName: 'korzinka', category: 'groceries', usageCount: 1, fromPayments: true }],
      words: [],
    }));
    fs.writeFileSync(legacyFile('learning-data.json'), JSON.stringify([
      { originalText: '', originalParsing: parsing, userCorrection: { category: 'groceries' }, userId: 'owner', timestamp: '2026-11-01T00:00:00Z', confidence: 1, recordId: 'r0', merchant: 'korzinka' },
    ]));
    const service = new TransactionLearningService(tempDir);

    expect((await service.learnedMerchants('owner')).get('korzinka')).toBe('groceries');
    expect((await service.learnedMerchants('newcomer')).size).toBe(0);
    expect((await service.learnedMerchants()).size).toBe(0);

    // The owner's next lesson writes their own files from what they had; the shared ones stay as they were
    const before = fs.readFileSync(legacyFile('patterns.json'), 'utf-8');
    await service.learnCategory(merchant('owner', 'r1', 'cafe', 'evos'));
    const own = JSON.parse(fs.readFileSync(path.join(tempDir, 'data', 'learning', 'owner', 'patterns.json'), 'utf-8'));
    expect(own.merchants.map((pattern: { normalizedName: string }) => pattern.normalizedName).sort()).toEqual(['evos', 'korzinka']);
    expect(fs.readFileSync(legacyFile('patterns.json'), 'utf-8')).toBe(before);
    // Taking back a lesson of the time before works on the owner's own copy
    await service.unlearnRecord('r0', 'owner');
    expect((await service.learnedMerchants('owner')).get('korzinka')).toBeUndefined();
  });

  // #773: «Удалить мои данные» — what the person taught is gone; the shared files of before do not come back to them
  it('a user who deleted their data starts from the seed, as a newcomer', async () => {
    fs.writeFileSync(legacyFile('patterns.json'), JSON.stringify({
      categories: [],
      merchants: [{ aliases: ['korzinka'], normalizedName: 'korzinka', category: 'groceries', usageCount: 1, fromPayments: true }],
      words: [],
    }));
    fs.writeFileSync(legacyFile('learning-data.json'), JSON.stringify([
      { originalText: '', originalParsing: parsing, userCorrection: { category: 'groceries' }, userId: 'owner', timestamp: '2026-11-01T00:00:00Z', confidence: 1, recordId: 'r0', merchant: 'korzinka' },
    ]));
    const service = new TransactionLearningService(tempDir);
    await service.learnCategory(merchant('owner', 'r1', 'cafe', 'evos'));
    await service.learnCategory(merchant('alice', 'r2', 'cafe', 'secretshop'));

    await service.forget('owner');
    await service.forget('alice');

    expect((await service.learnedMerchants('owner')).size).toBe(0);
    expect((await service.learnedMerchants('alice')).size).toBe(0);
    expect(fs.readdirSync(path.join(tempDir, 'data', 'learning'))).toEqual(['owner']);
    // A new user with the same id later is fresh too
    expect((await new TransactionLearningService(tempDir).learnedMerchants('owner')).size).toBe(0);
  });

  it('a user id that is not a plain folder name is hashed, never a path', async () => {
    const service = new TransactionLearningService(tempDir);
    await service.learnCategory(words('../../escape', 'r1', 'groceries', 'zzqx'));

    const folders = fs.readdirSync(path.join(tempDir, 'data', 'learning'));
    expect(folders).toHaveLength(1);
    expect(folders[0]).toMatch(/^[0-9a-f]{64}$/);
    expect((await service.tentativeCategoryWords('../../escape')).get('groceries')).toEqual(['zzqx']);
  });
});
