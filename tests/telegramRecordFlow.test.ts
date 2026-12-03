import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { AppConfig } from '../src/shared/infrastructure/config/appConfig';
import { TransactionModule } from '../src/modules/transaction/transactionModule';
import { SqliteTransactionRepository } from '../src/modules/transaction/infrastructure/persistence/SqliteTransactionRepository';
import { CategoryModule } from '../src/modules/category/categoryModule';
import { SqliteCategoryRepository } from '../src/modules/category/infrastructure/SqliteCategoryRepository';
import { AccountModule } from '../src/modules/account/accountModule';
import { SqliteAccountRepository } from '../src/modules/account/infrastructure/SqliteAccountRepository';
import { SqliteAccountMoveRepository } from '../src/modules/account/infrastructure/SqliteAccountMoveRepository';
import { UserModule } from '../src/modules/user/userModule';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';
import { SqliteUserSettingsRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserSettingsRepository';
import { BotMessageModule } from '../src/modules/botMessage/botMessageModule';
import { SqliteBotMessageRepository } from '../src/modules/botMessage/infrastructure/SqliteBotMessageRepository';
import { resolveUserIdToUUID } from '../src/shared/application/helpers/userIdResolver';
import { addDaysToDateOnly, todayDateOnly } from '../src/shared/domain/dates/dateOnly';
import { absoluteDate } from '../src/delivery/messaging/telegram/formatters/recordMessage';
import { CaptureAssumption } from '../src/modules/voiceProcessing/domain/processedTransaction';
import { ProcessVoiceOptions } from '../src/modules/voiceProcessing/application/processVoiceInput';
import { VoiceInput } from '../src/modules/voiceProcessing/domain/voiceInput';
import { ItemWithoutAmount } from '../src/modules/voiceProcessing/domain/processedTransaction';
import { NoSpeechDetectedError } from '../src/modules/voiceProcessing/domain/voiceErrors';
import { StorageError, ValidationError } from '../src/shared/domain/errors/AppError';
import { TranscriptionService } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { ProcessTextInputUseCase } from '../src/modules/voiceProcessing/application/processTextInput';
import { QuickCaptureService } from '../src/modules/quickCapture/application/quickCaptureService';
import { TransactionLearningService } from '../src/shared/application/learning/transactionLearning';
import { winstonLogger } from '../src/shared/infrastructure/logging';
import { MAX_CAPTURE_TEXT_LENGTH } from '../src/modules/voiceProcessing/domain/captureTextLimit';
import { DatabaseFile, prepareDatabaseOnce } from './helpers/testDatabase';
import { networkError, Refusal, REFUSAL, StandModules, TelegramStand } from './helpers/telegramStand';

// A voice message is not downloaded in tests; what it «says» is set by the test
jest.mock('../src/delivery/messaging/telegram/utils/fileDownloader', () => ({
  ...jest.requireActual('../src/delivery/messaging/telegram/utils/fileDownloader'),
  downloadVoiceFile: jest.fn(async (_url: string, fileId: string) => `/tmp/voice/${fileId}.ogg`),
  cleanupFile: jest.fn(async () => undefined),
}));

/**
 * FT-122 end to end on a real SQLite file: a phrase in the chat → one confirmation; «Изменить» → a
 * field in two presses; «Отменить» → struck through with «Вернуть»; /undo; and all of it after the bot
 * restarts. The bot is the one `startTelegramBot` assembles, on the real Telegraf (#280): Telegraf routes every
 * update — the commands, the presses, the order the handlers are registered in. Telegram is the stand's chat
 * (`tests/helpers/telegramStand.ts`): it keeps the messages the bot sent and edited and refuses as Telegram does.
 */

const NB = ' ';
const MINUS = '−';
const TELEGRAM_ID = 131184740;
/** What the bot says to an amount answer of two numbers or more (FT-224). */
const ONE_AMOUNT = `Вижу несколько чисел. Напишите одну сумму — например, 25${NB}000 или 25к.`;

/** What a capture of the phrase should write — the parser is not under test here. */
interface PlannedRecord {
  amountMinor: number;
  category: string;
  description: string;
  type?: 'income' | 'expense';
  account?: string;
  currency?: 'UZS' | 'USD';
  guessed?: boolean;
  /** «45» written for 45 000 (FT-123). */
  assumed?: string;
  /** The phrase, stored with the record as the parser stores it: what a category correction teaches (FT-184). */
  phrase?: string;
  /** The parse itself flagged the record (returned money, an amount it misread): stored with it, as the parser stores it. */
  parseFlagged?: boolean;
  /** Flagged with nothing stored about what put the flag: a record written before #448. */
  flaggedBefore448?: boolean;
}

/** What the free limit says for the next record (FT-091: off by default, on here when a test says so). */
interface LimitAnswer { allowed: boolean }

interface Running {
  ds: DataSource;
  modules: StandModules;
  transactionModule: TransactionModule;
  accountModule: AccountModule;
  categoryModule: CategoryModule;
  userModule: UserModule;
  botMessageModule: BotMessageModule;
  capture: jest.Mock;
  captureWithAmount: jest.Mock;
  voice: jest.Mock;
}

describe('bot record messages (FT-122)', () => {
  /** The bot's database: migrated once for the file, each test on its own copy, opened again on a restart. */
  const migrated = prepareDatabaseOnce();
  let db: DatabaseFile;
  let running: Running;
  let userId: string;
  /** Telegram: the chat with the person, kept across restarts of the bot. */
  let stand: TelegramStand;
  let plan: PlannedRecord[] = [];
  /** What the capture of the phrase names without an amount (FT-123). */
  let planMissing: ItemWithoutAmount[] = [];
  let heard = '';
  let limit: LimitAnswer = { allowed: true };
  const today = todayDateOnly();

  /** Writes the planned records the way the capture use cases do: through the create use case. */
  async function writePlan(transactionModule: TransactionModule, accountModule: AccountModule, owner: string) {
    const accounts = await accountModule.getBook().listForUser(owner);
    const transactions = [];
    for (const planned of plan) {
      const created = await transactionModule.getCreateTransactionUseCase().execute({
        userId: owner,
        amountMinor: planned.amountMinor,
        category: planned.category,
        type: planned.type ?? 'expense',
        description: planned.description,
        date: today,
        source: 'telegram',
        accountId: accounts.find(account => account.name === (planned.account ?? 'Карта'))?.id,
        currency: planned.currency,
        ...(planned.phrase ? {
          originalText: planned.phrase,
          originalParsing: { amount: planned.amountMinor / 100, category: planned.category, type: planned.type ?? 'expense' },
        } : {}),
        ...(planned.flaggedBefore448 ? { needsReview: true } : {}),
        ...(planned.parseFlagged ? {
          needsReview: true,
          originalParsing: { amount: planned.amountMinor / 100, category: planned.category, type: planned.type ?? 'expense', needsReview: true },
        } : {}),
      } as any);
      if (!created.success) throw created.error;
      const assumptions: CaptureAssumption[] = planned.guessed ? [{ kind: 'category', name: planned.category }] : [];
      if (planned.assumed) assumptions.push({ kind: 'thousands', written: planned.assumed, amount: planned.amountMinor / 100 });
      transactions.push({ id: created.data, amount: planned.amountMinor / 100, amountMinor: planned.amountMinor, type: planned.type ?? 'expense', category: planned.category, date: today, assumptions });
    }
    return transactions;
  }

  /** `subscription: false` — the bot without SubscriptionModule: its fallback chain, no free limit (#562). */
  async function start({ subscription = true }: { subscription?: boolean } = {}): Promise<Running> {
    const ds = await db.open();

    const categoryModule = new CategoryModule(new SqliteCategoryRepository(ds));
    const accountModule = new AccountModule(new SqliteAccountRepository(ds), undefined, new SqliteAccountMoveRepository(ds));
    const transactionModule = new TransactionModule(new SqliteTransactionRepository(ds));
    transactionModule.setCategoryResolver(categoryModule.getCatalog());
    transactionModule.setAccountResolver(accountModule.getBook());
    transactionModule.setCategoryLessons(new TransactionLearningService(db.dir));
    const userModule = new UserModule(new SqliteUserRepository(ds), new SqliteUserSettingsRepository(ds));
    const botMessageModule = new BotMessageModule(new SqliteBotMessageRepository(ds));

    // The capture writes the planned records the way QuickCaptureService does
    const capture = jest.fn(async ({ userId: owner }: { userId: string }) => ({
      transactions: await writePlan(transactionModule, accountModule, owner),
      debts: [],
      ...(planMissing.length ? { withoutAmount: planMissing } : {}),
    }));
    // The answer to «Сколько?» goes through the real pipeline: the item with the answer's amount (FT-123)
    const parser = { analyzeInput: jest.fn(), analyzeTransactions: jest.fn(), transcribe: jest.fn() } as unknown as TranscriptionService;
    const quickCapture = new QuickCaptureService(new ProcessTextInputUseCase(parser, transactionModule.getCreateTransactionUseCase()));
    const captureWithAmount = jest.fn((request: Parameters<QuickCaptureService['captureWithAmount']>[0]) => quickCapture.captureWithAmount(request));
    // The voice use case: what was heard goes to the caller first, as ProcessVoiceInputUseCase does
    const voice = jest.fn(async (input: VoiceInput, options: ProcessVoiceOptions = {}) => {
      if (!heard.trim()) throw new NoSpeechDetectedError();
      if (await options.takeHeardText?.(heard)) return { text: heard, transactions: [], debts: [] };
      return {
        text: heard,
        transactions: await writePlan(transactionModule, accountModule, input.userId),
        debts: [],
        ...(planMissing.length ? { withoutAmount: planMissing } : {}),
      };
    });
    const subscriptionModule = {
      getCheckLimitUseCase: () => ({
        execute: async () => ({ ...limit, isPremium: false, currentUsage: 50, limit: 50, remaining: 0, message: 'Лимит записей исчерпан.' }),
      }),
      getIncrementUsageUseCase: () => ({ execute: async () => undefined }),
    };

    const modules: StandModules = {
      transactionModule,
      accountModule,
      categoryModule,
      userModule,
      botMessageModule,
      ...(subscription ? { subscriptionModule } : {}),
      quickCaptureModule: { getQuickCaptureService: () => ({ capture, captureWithAmount }) },
      voiceModule: { getProcessVoiceInputUseCase: () => ({ execute: voice }) },
    };
    stand.start(modules);

    return { ds, transactionModule, accountModule, categoryModule, userModule, botMessageModule, capture, captureWithAmount, voice, modules };
  }

  /** The bot process stops: the connection closes; what is in memory is gone. */
  async function restart(options: { subscription?: boolean } = {}): Promise<void> {
    await running.ds.destroy();
    running = await start(options);
  }

  /**
   * The person writes in the chat — as a Telegram reply to a bot message with `replyTo`; returns the id of
   * the chat's newest message: the bot's last answer.
   */
  async function write(text: string, records: PlannedRecord[] = [], extra: { missing?: ItemWithoutAmount[]; replyTo?: number } = {}): Promise<number> {
    plan = records;
    planMissing = extra.missing ?? [];
    await stand.write(text, { replyTo: extra.replyTo });
    return stand.lastMessageId;
  }

  /** The person sends a voice message that is heard as `words`; returns the id of the bot's last message. */
  async function say(words: string, records: PlannedRecord[] = [], missing: ItemWithoutAmount[] = []): Promise<number> {
    plan = records;
    planMissing = missing;
    heard = words;
    await stand.say();
    return stand.lastMessageId;
  }

  /**
   * The person deletes a bot message from the chat, or clears the history: Telegram refuses to edit it — «message to
   * edit not found», or the refusal given (#277).
   */
  function deleteFromChat(messageId: number, refusal?: string) {
    stand.deleteFromChat(messageId, refusal === undefined ? undefined : { error_code: 400, description: refusal });
  }

  /** Telegram refuses every edit of this message. */
  function refuseEdits(messageId: number, refusal: Refusal | Error) {
    stand.refuse('editMessageText', refusal, { messageId, times: Infinity });
  }

  function awaiting() {
    return running.botMessageModule.getLog().awaitingAmount(String(TELEGRAM_ID));
  }

  /** Presses a button by its data; returns what the bot answered the press with. */
  function pressData(messageId: number, data: string, options: { from?: number } = {}) {
    return stand.pressData(messageId, data, options);
  }

  function press(messageId: number, label: string) {
    return stand.press(messageId, label);
  }

  /** The callback data of a button as it is now: pressed again later, it is a stale keyboard or a double tap. */
  function dataOf(messageId: number, label: string): string {
    return stand.dataOf(messageId, label);
  }

  function text(messageId: number): string {
    return stand.textOf(messageId);
  }

  function labels(messageId: number): string[][] {
    return stand.labelsOf(messageId);
  }

  /** The bot messages in the chat. */
  const sent = () => stand.botMessages();

  async function record(id: string) {
    const found = await running.transactionModule.getGetTransactionByIdUseCase().execute(id, { includeDeleted: true });
    if (!found.success) throw found.error;
    return found.data;
  }

  async function recordIdsOf(messageId: number): Promise<string[]> {
    return (await running.botMessageModule.getLog().find(String(TELEGRAM_ID), messageId))!.recordIds;
  }

  const taxi: PlannedRecord = { amountMinor: 1_800_000, category: 'Транспорт', description: 'такси', account: 'Наличные' };
  const lunch: PlannedRecord = { amountMinor: 14_500_000, category: 'Кафе', description: 'Обед с командой' };
  const coffee: PlannedRecord = { amountMinor: 2_500_000, category: 'Кафе', description: 'кофе' };

  beforeEach(async () => {
    limit = { allowed: true };
    db = migrated.newFile();
    jest.spyOn(AppConfig, 'getWebAppUrl').mockReturnValue('https://miniapp.test');
    stand = new TelegramStand({ id: TELEGRAM_ID, first_name: 'Shukur' });
    stand.install();
    running = await start();
    userId = await resolveUserIdToUUID(String(TELEGRAM_ID), running.userModule);
    await running.accountModule.getBook().listForUser(userId); // «Карта»
    for (const body of [{ name: 'Наличные', kind: 'cash', currency: 'UZS' }, { name: 'Доллары', kind: 'card', currency: 'USD' }]) {
      const created = await running.accountModule.getCreateAccountUseCase().execute({ userId, body });
      if (!created.success) throw created.error;
    }
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await db.remove();
  });

  it('confirms a phrase with several records in one message and remembers which records it shows', async () => {
    const message = await write('кофе 25к, такси 18к', [coffee, { ...taxi, account: 'Карта' }]);

    expect(text(message)).toBe(
      `<b>Расходы ${MINUS}43${NB}000${NB}сум · 2 записи</b>\n`
      + `${MINUS}25${NB}000 · Кафе · «Кофе»\n`
      + `${MINUS}18${NB}000 · Транспорт · «Такси»\n`
      + `Карта · ${absoluteDate(today, today)}`
    );
    expect(labels(message)).toEqual([[`${MINUS}25${NB}000 · «Кофе»`], [`${MINUS}18${NB}000 · «Такси»`], ['Отменить все']]);
    expect(await recordIdsOf(message)).toHaveLength(2);
    expect(sent().filter(message => message.text.includes('Кофе'))).toHaveLength(1);
  });

  it('«Изменить» → «Категорию» → a category: two presses to the field, then the record changes', async () => {
    const message = await write('такси 18к нал', [taxi]);
    const [id] = await recordIdsOf(message);

    await press(message, 'Изменить');
    expect(labels(message)[0]).toEqual(['Сумму', 'Категорию']);
    await press(message, 'Категорию');
    expect(labels(message)[0]).toEqual(['Продукты', 'Кафе']);
    expect(labels(message).flat()).toContain('✓ Транспорт');

    await press(message, 'Кафе');

    expect((await record(id)).category).toBe('Кафе');
    expect(text(message)).toContain('Кафе · «Такси»');
    expect(text(message)).toMatch(/<i>Категория: Кафе\.<\/i>$/);
    expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
  });

  it('without HTTPS — WEB_APP_URL=http://localhost:3000 — «Изменить» and «Дату» are drawn without the links to Kapelka (#278)', async () => {
    jest.spyOn(AppConfig, 'getWebAppUrl').mockReturnValue('http://localhost:3000');
    const message = await write('такси 18к нал', [taxi]);

    const edit = await press(message, 'Изменить');
    expect(labels(message)).toEqual([['Сумму', 'Категорию'], ['Счёт', 'Дату'], ['Готово'], ['Отменить запись']]);
    const date = await press(message, 'Дату');
    expect(labels(message)).toEqual([['✓ Сегодня', 'Вчера'], ['Позавчера'], ['‹ Назад']]);

    for (const answers of [edit, date]) expect(answers).not.toContain('Произошла ошибка. Попробуйте снова.');
  });

  it('a category picked with «Изменить» teaches the parser, as a correction in the Mini App does (FT-184)', async () => {
    const zzqx: PlannedRecord = { amountMinor: 5_000_000, category: 'Покупки', description: 'ZZQX', phrase: 'zzqx 50000', guessed: true };
    // A pattern counts from its second use (MIN_PATTERN_USES)
    for (let written = 0; written < 2; written += 1) {
      const message = await write('zzqx 50000', [zzqx]);
      await press(message, 'Изменить');
      await press(message, 'Категорию');
      await press(message, 'Продукты');
    }

    const learned = await new TransactionLearningService(db.dir).learnedCategoryWords();
    expect(learned.get('groceries')).toContain('zzqx');
  });

  it('«Это доход» switches the record to income only once an income category is picked', async () => {
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Категорию');

    await press(message, 'Это доход');
    expect((await record(id)).type).toBe('expense');
    expect(labels(message)[0]).toEqual(['Зарплата', 'Фриланс']);

    await press(message, 'Фриланс');

    const changed = await record(id);
    expect(changed).toEqual(expect.objectContaining({ type: 'income', semanticType: 'income', category: 'Фриланс' }));
    expect(text(message)).toContain(`<b>Доход +145${NB}000${NB}сум</b>`);
    expect(text(message)).toContain('Теперь это доход. Категория: Фриланс.');
  });

  it('«Счёт» offers the accounts in the record’s currency and moves the record', async () => {
    const message = await write('обед 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Счёт');

    expect(labels(message)).toEqual([['✓ Карта', 'Наличные'], ['‹ Назад']]);
    await press(message, 'Наличные');

    const accounts = await running.accountModule.getBook().listForUser(userId);
    expect((await record(id)).accountId).toBe(accounts.find(account => account.name === 'Наличные')!.id);
    expect(text(message)).toContain(`Наличные · ${absoluteDate(today, today)}`);
    expect(text(message)).toContain('Счёт: Наличные.');
  });

  it('«Дату» → «Вчера» moves the record a day back and writes the date itself', async () => {
    const message = await write('обед 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    const yesterday = addDaysToDateOnly(today, -1);
    await press(message, 'Изменить');
    await press(message, 'Дату');

    expect(labels(message)[0]).toEqual(['✓ Сегодня', 'Вчера']);
    await press(message, 'Вчера');

    expect((await record(id)).date).toBe(yesterday);
    expect(text(message)).toContain(`Карта · ${absoluteDate(yesterday, today)}`);
    expect(text(message)).toContain(`Дата: ${absoluteDate(yesterday, today)}.`);
  });

  it('«Сумму» takes the next text as the new amount and says what changed', async () => {
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');
    expect(text(message)).toMatch(/<b>Напишите новую сумму — например, 150к\.<\/b>$/);

    const reply = await write('150к');

    expect(running.capture).toHaveBeenCalledTimes(1); // only the phrase itself
    expect((await record(id)).amountMinor).toBe(15_000_000);
    expect(text(reply)).toBe(`Изменил: ${MINUS}150${NB}000${NB}сум · «Обед с командой»`);
    expect(text(message)).toContain(`<b>Расход ${MINUS}150${NB}000${NB}сум</b>`);
    expect(text(message)).toContain(`<i>Сумма изменена: было 145${NB}000.</i>`);
    expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
  });

  it('reads «45» as 45 000 сум and says so', async () => {
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    const reply = await write('45');

    expect((await record(id)).amountMinor).toBe(4_500_000);
    expect(text(reply)).toBe(`Изменил: ${MINUS}45${NB}000${NB}сум · «Обед с командой». «45» понял как 45${NB}000${NB}сум`);
  });

  it.each<[string, number]>([
    ['145к сума', 14_500_000],
    ['2 сума', 200],
    ['145к сумов', 14_500_000],
  ])('«Сумму» answered «%s» changes the amount in сум and writes no new record (#525)', async (reply, amountMinor) => {
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');
    // A different amount first, so the answer is seen to change it
    await write('150к');
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    await write(reply);

    expect(running.capture).toHaveBeenCalledTimes(1); // only the phrase itself
    expect(await record(id)).toEqual(expect.objectContaining({ amountMinor, currency: 'UZS' }));
    expect(await awaiting()).toBeNull();
  });

  it('a dollar amount moves a сум record to the dollar account', async () => {
    const message = await write('наушники 600к', [{ amountMinor: 60_000_000, category: 'Покупки', description: 'наушники' }]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    await write('55$');

    const accounts = await running.accountModule.getBook().listForUser(userId);
    expect(await record(id)).toEqual(expect.objectContaining({
      amountMinor: 5_500,
      currency: 'USD',
      accountId: accounts.find(account => account.name === 'Доллары')!.id,
    }));
    expect(text(message)).toContain(`<b>Расход ${MINUS}55,00${NB}USD</b>`);
    expect(text(message)).toContain('Доллары · ');
  });

  it('keeps waiting for the amount after zero, and refuses dollars without a dollar account', async () => {
    const accounts = await running.accountModule.getBook().listForUser(userId);
    const dollars = accounts.find(account => account.name === 'Доллары')!;
    const message = await write('обед 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    expect(text(await write('0'))).toBe('Сумма должна быть больше нуля.');
    const hidden = await running.accountModule.getUpdateAccountUseCase().execute({ userId, accountId: dollars.id, body: { isHidden: true } });
    expect(hidden.success).toBe(true);
    expect(text(await write('55$'))).toBe('Счёта в долларах нет — добавьте его в Kapelka.');

    expect((await record(id)).amountMinor).toBe(14_500_000);
    expect((await running.botMessageModule.getLog().awaitingAmount(String(TELEGRAM_ID)))?.messageId).toBe(message);
  });

  // FT-224: «25000 300» was glued into 25 000 300 сум; two numbers are not one amount
  it('asks again when the answer is two numbers, and «25 000 300» is one', async () => {
    const message = await write('наушники 600к', [{ amountMinor: 60_000_000, category: 'Покупки', description: 'наушники' }]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    expect(text(await write('25000 300'))).toBe(ONE_AMOUNT);
    expect(text(await write('25 000, 18 000'))).toBe(ONE_AMOUNT);

    expect(running.capture).toHaveBeenCalledTimes(1);
    expect((await record(id)).amountMinor).toBe(60_000_000);
    expect((await awaiting())?.messageId).toBe(message);

    await write('25 000 300');
    expect((await record(id)).amountMinor).toBe(2_500_030_000);
    expect(await awaiting()).toBeNull();
  });

  it('closes the amount question when the next text is something else, and records that text', async () => {
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    await write('кофе 25к', [coffee]);

    expect(running.capture).toHaveBeenCalledTimes(2);
    expect((await record(id)).amountMinor).toBe(14_500_000);
    expect(labels(message)[0]).toEqual(['Сумму', 'Категорию']);
    expect(await running.botMessageModule.getLog().awaitingAmount(String(TELEGRAM_ID))).toBeNull();
  });

  // #559: as a voice heard that long — refused before it is offered as the answer, so the question stays open
  it('a text longer than the capture path parses is refused and leaves the amount question open', async () => {
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');
    const asked = text(message);

    const refusal = await write('кофе 25к '.repeat(300));

    expect(text(refusal)).toContain('Сообщение слишком длинное');
    expect(running.capture).toHaveBeenCalledTimes(1);
    expect((await awaiting())?.messageId).toBe(message);
    expect(text(message)).toBe(asked);

    await write('150к');
    expect((await record(id)).amountMinor).toBe(15_000_000);
  });

  it('a voice message that is not an amount closes the question: a later number does not touch the record', async () => {
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    const voiceReply = await say('такси двадцать тысяч', [{ ...taxi, amountMinor: 2_000_000 }]);

    expect(await awaiting()).toBeNull();
    expect(labels(message)[0]).toEqual(['Сумму', 'Категорию']);
    expect(text(message)).not.toContain('Напишите новую сумму');
    expect(text(voiceReply)).toContain(`<b>Расход ${MINUS}20${NB}000${NB}сум</b>`);
    expect(text(voiceReply)).toContain('Расслышал: «такси двадцать тысяч»');

    await write('300');

    expect((await record(id)).amountMinor).toBe(14_500_000);
    expect(running.capture).toHaveBeenCalledTimes(2); // «300» is a phrase of its own now
  });

  it('a voice message that is only an amount answers the question, as text does', async () => {
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    const reply = await say('150 тысяч.', [coffee]);

    expect((await record(id)).amountMinor).toBe(15_000_000);
    expect(text(reply)).toBe(`Изменил: ${MINUS}150${NB}000${NB}сум · «Обед с командой»`);
    expect(text(message)).toContain(`<i>Сумма изменена: было 145${NB}000.</i>`);
    // Nothing was written from it
    expect(sent().some(message => message.text.includes('«Кофе»'))).toBe(false);
    expect(await awaiting()).toBeNull();
  });

  it('a command closes the question before it runs', async () => {
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    await write('/today');

    expect(await awaiting()).toBeNull();
    expect(labels(message)[0]).toEqual(['Сумму', 'Категорию']);
    await write('300');
    expect((await record(id)).amountMinor).toBe(14_500_000);
  });

  it('«/ 25к» is not a command: it answers «Сумму» and writes no new record (#309)', async () => {
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    const reply = await write('/ 25к', [coffee]);

    expect(running.capture).toHaveBeenCalledTimes(1); // only the phrase itself
    expect((await record(id)).amountMinor).toBe(2_500_000);
    expect(text(reply)).toBe(`Изменил: ${MINUS}25${NB}000${NB}сум · «Обед с командой»`);
    expect(sent().some(message => message.text.includes('«Кофе»'))).toBe(false);
    expect(await awaiting()).toBeNull();

    // With no question open, the same «/» before a phrase goes to the capture
    await write('/ 18к такси', [taxi]);
    expect(running.capture).toHaveBeenCalledTimes(2);
    expect(running.capture).toHaveBeenLastCalledWith(expect.objectContaining({ text: '/ 18к такси' }));
  });

  it('/undo of the record whose amount is asked closes the question and cancels it', async () => {
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    await write('/undo');

    expect(await awaiting()).toBeNull();
    expect((await record(id)).deletedAt).toBeTruthy();
    expect(labels(message)).toEqual([['Вернуть']]);
  });

  it('answers «Сумму» even when the free limit of records is reached: it corrects a record, it adds none', async () => {
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');
    limit = { allowed: false };

    const reply = await write('150к');

    expect((await record(id)).amountMinor).toBe(15_000_000);
    expect(text(reply)).toBe(`Изменил: ${MINUS}150${NB}000${NB}сум · «Обед с командой»`);

    // A new phrase still meets the limit
    const paywall = await write('кофе 25к', [coffee]);
    expect(text(paywall)).toContain('Лимит записей исчерпан.');
    expect(running.capture).toHaveBeenCalledTimes(1);
  });

  // #562: «слишком длинное» comes before the free limit — the paywall would promise what the text cannot get: bought,
  // it is still refused. Nothing is written either way, and the amount question stays open
  it('refuses a text too long to parse before the free limit, with the amount question open or not', async () => {
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');
    limit = { allowed: false };

    const refusal = await write('кофе 25к '.repeat(300));

    expect(text(refusal)).toContain('Сообщение слишком длинное');
    expect(text(refusal)).not.toContain('Лимит записей исчерпан.');
    expect((await awaiting())?.messageId).toBe(message);

    await write('150к');
    expect((await record(id)).amountMinor).toBe(15_000_000);

    const closed = await write('кофе 25к '.repeat(300));
    expect(text(closed)).toContain('Сообщение слишком длинное');
    expect(running.capture).toHaveBeenCalledTimes(1);
  });

  // #562: the bot without SubscriptionModule has its own chain; the long text is refused there too, the question open
  it('without the subscription module too, a text too long to parse is refused and the amount question stays open', async () => {
    await restart({ subscription: false });
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    const refusal = await write('кофе 25к '.repeat(300));

    expect(text(refusal)).toContain('Сообщение слишком длинное');
    expect((await awaiting())?.messageId).toBe(message);
    expect(running.capture).toHaveBeenCalledTimes(1);

    await write('150к');
    expect((await record(id)).amountMinor).toBe(15_000_000);
  });

  // #562: the border is MAX_CAPTURE_TEXT_LENGTH: a text of exactly 2000 characters answers «Сумму», 2001 is refused
  it('answers «Сумму» with a text of exactly the longest length and refuses one character more', async () => {
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    const tooLong = `150к${' '.repeat(MAX_CAPTURE_TEXT_LENGTH - 3)}`;
    expect(tooLong).toHaveLength(MAX_CAPTURE_TEXT_LENGTH + 1);
    const refusal = await write(tooLong);
    expect(text(refusal)).toContain('Сообщение слишком длинное');
    expect((await record(id)).amountMinor).toBe(14_500_000);
    expect((await awaiting())?.messageId).toBe(message);

    await write(tooLong.slice(0, MAX_CAPTURE_TEXT_LENGTH));
    expect((await record(id)).amountMinor).toBe(15_000_000);
    expect(running.capture).toHaveBeenCalledTimes(1);
  });

  it('reads «45» as 45 000 сум for an income too', async () => {
    const message = await write('фриланс 300к', [{ amountMinor: 30_000_000, category: 'Фриланс', description: 'фриланс', type: 'income' }]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    const reply = await write('45');

    expect((await record(id)).amountMinor).toBe(4_500_000);
    expect(text(reply)).toBe(`Изменил: +45${NB}000${NB}сум · «Фриланс». «45» понял как 45${NB}000${NB}сум`);
  });

  it('«150к» under a dollar record is сум: the record moves to a сум account', async () => {
    const message = await write('наушники 60$', [{ amountMinor: 6_000, category: 'Покупки', description: 'наушники', account: 'Доллары', currency: 'USD' }]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');
    expect(text(message)).toMatch(/например, 60\$\.<\/b>$/);

    await write('150к');

    const accounts = await running.accountModule.getBook().listForUser(userId);
    expect(await record(id)).toEqual(expect.objectContaining({
      amountMinor: 15_000_000,
      currency: 'UZS',
      accountId: accounts.find(account => account.name === 'Карта')!.id,
    }));
    expect(text(message)).toContain(`<b>Расход ${MINUS}150${NB}000${NB}сум</b>`);
  });

  it('«18к нал» answers the question and moves the record to cash', async () => {
    const message = await write('такси 25к', [{ ...taxi, amountMinor: 2_500_000, account: 'Карта' }]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    const reply = await write('18к нал');

    const accounts = await running.accountModule.getBook().listForUser(userId);
    expect(running.capture).toHaveBeenCalledTimes(1);
    expect(await record(id)).toEqual(expect.objectContaining({
      amountMinor: 1_800_000,
      accountId: accounts.find(account => account.name === 'Наличные')!.id,
    }));
    expect(text(reply)).toBe(`Изменил: ${MINUS}18${NB}000${NB}сум · «Такси»`);
    expect(text(message)).toContain(`Наличные · ${absoluteDate(today, today)}`);
  });

  it('a picker of a record deleted in the app meanwhile draws the record cancelled instead of failing', async () => {
    const message = await write('такси 18к нал', [taxi]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Категорию');
    const deleted = await running.transactionModule.getDeleteTransactionUseCase().execute({ id });
    expect(deleted.success).toBe(true);

    const answers = await press(message, 'Кафе');

    expect(answers).not.toContain('Произошла ошибка. Попробуйте снова.');
    expect((await record(id)).deletedAt).toBeTruthy();
    expect(text(message)).toContain('Отменено — в приложении этой записи нет.');
    expect(labels(message)).toEqual([['Вернуть']]);
  });

  it('«Отменить «…»» of a record deleted in the app meanwhile does not cancel the other records', async () => {
    const message = await write('кофе 25к, такси 18к', [coffee, taxi]);
    const [coffeeId, taxiId] = await recordIdsOf(message);
    await press(message, `${MINUS}18${NB}000 · «Такси»`);
    await running.transactionModule.getDeleteTransactionUseCase().execute({ id: taxiId });

    await press(message, 'Отменить «Такси»');

    expect((await record(coffeeId)).deletedAt).toBeFalsy();
    expect(labels(message)).toEqual([[`${MINUS}25${NB}000 · «Кофе»`], ['Вернуть «Такси»'], ['Отменить все']]);
  });

  it('a stale «Вернуть» on a record already back says nothing came back', async () => {
    const message = await write('такси 18к нал', [taxi]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Отменить');
    const restored = await running.transactionModule.getRestoreTransactionUseCase().execute({ id });
    expect(restored.success).toBe(true);

    await press(message, 'Вернуть');

    expect(text(message)).not.toContain('возвращена');
    expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
  });

  it('«Отменить» strikes the record through and «Вернуть» brings it back', async () => {
    const message = await write('такси 18к нал', [taxi]);
    const [id] = await recordIdsOf(message);

    await press(message, 'Отменить');

    expect((await record(id)).deletedAt).toBeTruthy();
    expect(await running.transactionModule.getRepository().findById(id)).toBeNull();
    expect(text(message)).toContain(`<s><b>Расход ${MINUS}18${NB}000${NB}сум</b></s>`);
    expect(text(message)).toContain('Отменено — в приложении этой записи нет.');
    expect(labels(message)).toEqual([['Вернуть']]);

    await press(message, 'Вернуть');

    expect((await record(id)).deletedAt).toBeFalsy();
    expect(text(message)).not.toContain('<s>');
    expect(text(message)).toMatch(/<i>Запись возвращена\.<\/i>$/);
    expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
  });

  it('cancels one record of several from its own «Изменить»', async () => {
    const message = await write('кофе 25к, такси 18к', [coffee, taxi]);
    const [coffeeId, taxiId] = await recordIdsOf(message);

    await press(message, `${MINUS}18${NB}000 · «Такси»`);
    expect(text(message)).toMatch(/<i>Меняем «Такси»\. Что именно\?<\/i>$/);
    await press(message, 'Отменить «Такси»');

    expect((await record(taxiId)).deletedAt).toBeTruthy();
    expect((await record(coffeeId)).deletedAt).toBeFalsy();
    expect(labels(message)).toEqual([[`${MINUS}25${NB}000 · «Кофе»`], ['Вернуть «Такси»'], ['Отменить все']]);
  });

  it('/undo cancels the chat’s last record, says what it cancelled and offers «Вернуть»', async () => {
    const first = await write('кофе 25к', [coffee]);
    const second = await write('такси 18к нал', [taxi]);
    const [taxiId] = await recordIdsOf(second);

    const reply = await write('/undo');

    expect((await record(taxiId)).deletedAt).toBeTruthy();
    expect(text(reply)).toBe(`Отменил последнюю запись: ${MINUS}18${NB}000${NB}сум · «Такси»`);
    expect(labels(reply)).toEqual([['Вернуть']]);
    expect(text(second)).toContain('Отменено — в приложении этой записи нет.');
    expect(labels(second)).toEqual([['Вернуть']]);
    expect(text(first)).not.toContain('Отменено');

    await press(reply, 'Вернуть');

    expect((await record(taxiId)).deletedAt).toBeFalsy();
    expect(text(reply)).toBe('Вернул запись.');
    expect(labels(reply)).toEqual([]);
    expect(text(second)).toMatch(/<i>Запись возвращена\.<\/i>$/);
  });

  // #281: «Отменил последнюю запись: 2 записи» named one record and counted two
  it('/undo of a message with several records says how many it cancelled, and «Вернуть» brings all back', async () => {
    const message = await write('кофе 25к, такси 18к', [coffee, taxi]);
    const [coffeeId, taxiId] = await recordIdsOf(message);

    const reply = await write('/undo');

    expect((await record(coffeeId)).deletedAt).toBeTruthy();
    expect((await record(taxiId)).deletedAt).toBeTruthy();
    expect(text(reply)).toBe('Отменил: 2 записи');
    expect(labels(reply)).toEqual([['Вернуть']]);

    await press(reply, 'Вернуть');

    expect((await record(coffeeId)).deletedAt).toBeFalsy();
    expect((await record(taxiId)).deletedAt).toBeFalsy();
    expect(text(reply)).toBe('Вернул записи.');
  });

  it('/undo again goes one record further back, and says when there is nothing left', async () => {
    const first = await write('кофе 25к', [coffee]);
    await write('такси 18к нал', [taxi]);

    await write('/undo');
    const again = await write('/undo');

    expect(text(again)).toContain('«Кофе»');
    expect(text(first)).toContain('Отменено');
    expect(text(await write('/undo'))).toBe('Отменять нечего: записей из чата пока нет.');
  });

  it('«Вернуть» under the /undo reply brings back only what /undo cancelled', async () => {
    const message = await write('кофе 25к, такси 18к', [coffee, taxi]);
    const [coffeeId, taxiId] = await recordIdsOf(message);
    await press(message, `${MINUS}18${NB}000 · «Такси»`);
    await press(message, 'Отменить «Такси»');

    const reply = await write('/undo');
    expect(text(reply)).toBe(`Отменил последнюю запись: ${MINUS}25${NB}000${NB}сум · «Кофе»`);
    expect(labels(message)).toEqual([['Вернуть']]); // one record comes back

    await press(reply, 'Вернуть');

    expect((await record(coffeeId)).deletedAt).toBeFalsy();
    expect((await record(taxiId)).deletedAt).toBeTruthy();
    expect(text(reply)).toBe('Вернул запись.');
    expect(text(message)).toMatch(/<i>Запись возвращена\.<\/i>$/);
    expect(labels(message)).toEqual([[`${MINUS}25${NB}000 · «Кофе»`], ['Вернуть «Такси»'], ['Отменить все']]);
  });

  it('«Вернуть» on the message after /undo also brings back only what /undo cancelled', async () => {
    const message = await write('кофе 25к, такси 18к', [coffee, taxi]);
    const [coffeeId, taxiId] = await recordIdsOf(message);
    await press(message, `${MINUS}18${NB}000 · «Такси»`);
    await press(message, 'Отменить «Такси»');
    const reply = await write('/undo');

    await press(message, 'Вернуть');

    expect((await record(coffeeId)).deletedAt).toBeFalsy();
    expect((await record(taxiId)).deletedAt).toBeTruthy();
    expect(text(reply)).toBe('Вернул запись.');

    // «Отменить все» then «Вернуть все» brings back both: the message's own cancel is not /undo's
    await press(message, 'Отменить все');
    expect(labels(message)).toEqual([['Вернуть все']]);
    await press(message, 'Вернуть все');
    expect((await record(taxiId)).deletedAt).toBeFalsy();
  });

  it('«Вернуть» under the cancelled record also closes the /undo reply', async () => {
    const message = await write('такси 18к нал', [taxi]);
    const reply = await write('/undo');

    await press(message, 'Вернуть');

    expect(text(reply)).toBe('Вернул запись.');
    expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
  });

  describe('Telegram around the bot (#280)', () => {
    const rows = async () => Number((await running.ds.query('SELECT COUNT(*) AS n FROM "transactions" WHERE "deleted_at" IS NULL'))[0].n);

    // Polling hands a batch of getUpdates to the handlers side by side; the bot takes one chat's updates one at a time,
    // in Telegram's order (#317). A batch is everything that came while the bot did not poll: the PC asleep, a restart
    describe('one batch of getUpdates is handled in the order Telegram sent it (#317)', () => {
      it('a phrase and /undo: /undo cancels that phrase, not the record before it', async () => {
        const first = await write('кофе 25к', [coffee]);
        const [coffeeId] = await recordIdsOf(first);
        plan = [taxi];
        planMissing = [];

        const [confirmation, reply, ...rest] = await stand.deliver([stand.textUpdate('такси 18к нал'), stand.textUpdate('/undo')]);

        expect(rest).toEqual([]);
        expect(reply.text).toBe(`Отменил последнюю запись: ${MINUS}18${NB}000${NB}сум · «Такси»`);
        const [taxiId] = await recordIdsOf(confirmation.id);
        expect((await record(taxiId)).deletedAt).toBeTruthy();
        expect((await record(coffeeId)).deletedAt).toBeFalsy();
        expect(text(confirmation.id)).toContain('Отменено — в приложении этой записи нет.');
        expect(text(first)).not.toContain('Отменено');
      });

      it('two /undo cancel the two last records, each with its own reply', async () => {
        const first = await write('кофе 25к', [coffee]);
        const second = await write('такси 18к нал', [taxi]);
        const [[coffeeId], [taxiId]] = [await recordIdsOf(first), await recordIdsOf(second)];

        const replies = await stand.deliver([stand.textUpdate('/undo'), stand.textUpdate('/undo')]);

        expect(replies.map(reply => reply.text)).toEqual([
          `Отменил последнюю запись: ${MINUS}18${NB}000${NB}сум · «Такси»`,
          `Отменил последнюю запись: ${MINUS}25${NB}000${NB}сум · «Кофе»`,
        ]);
        expect((await record(taxiId)).deletedAt).toBeTruthy();
        expect((await record(coffeeId)).deletedAt).toBeTruthy();
        expect(await rows()).toBe(0);
      });

      it('«такси» and «18к»: «18к» answers «Сколько?» and writes «Такси» for 18 000', async () => {
        plan = [];
        planMissing = [{ description: 'такси', category: 'Транспорт', type: 'expense', date: today }];

        const [question, answer, ...rest] = await stand.deliver([stand.textUpdate('такси'), stand.textUpdate('18к')]);

        expect(rest).toEqual([]);
        expect(running.capture).toHaveBeenCalledTimes(1);
        expect(running.captureWithAmount).toHaveBeenCalledTimes(1);
        const [taxiId] = await recordIdsOf(answer.id);
        expect(await record(taxiId)).toEqual(expect.objectContaining({ amountMinor: 1_800_000, category: 'Транспорт', description: 'такси' }));
        expect(answer.text).toContain(`<b>Расход ${MINUS}18${NB}000${NB}сум</b>`);
        expect(answer.text).toContain('«Такси»');
        expect(question.text).toContain('«Такси»');
        expect(await rows()).toBe(1);
        expect(await awaiting()).toBeNull();
      });
    });

    it('the same words twice in one batch of updates are two messages: two records, a confirmation each', async () => {
      plan = [coffee];
      planMissing = [];

      const confirmations = await stand.deliver([stand.textUpdate('кофе 25к'), stand.textUpdate('кофе 25к')]);

      expect(running.capture).toHaveBeenCalledTimes(2);
      expect(await rows()).toBe(2);
      expect(confirmations.map(message => message.text)).toEqual([expect.stringContaining('«Кофе»'), expect.stringContaining('«Кофе»')]);
      const shown = await Promise.all(confirmations.map(message => recordIdsOf(message.id)));
      expect(shown.map(ids => ids.length)).toEqual([1, 1]);
      expect(new Set(shown.flat()).size).toBe(2);
    });

    it('a person who blocks the bot while the phrase is parsed keeps the record; the bot answers them when they come back', async () => {
      const writeRecords = running.capture.getMockImplementation()!;
      running.capture.mockImplementationOnce(async request => {
        stand.block();
        return writeRecords(request);
      });
      plan = [taxi];

      // The confirmation is refused with 403; the bot does not try «Произошла ошибка» after it, and nothing reaches
      // bot.catch (#309) — a delivery fails the test otherwise
      await stand.write('такси 18к нал');

      expect(await rows()).toBe(1);
      expect(sent()).toEqual([]);
      expect(stand.calls.filter(call => call.method === 'sendMessage')).toEqual([
        expect.objectContaining({ refusedWith: expect.objectContaining({ code: 403 }) }),
      ]);

      const message = await write('кофе 25к', [coffee]);
      expect(text(message)).toContain('«Кофе»');
      expect(await rows()).toBe(2);
    });
  });

  describe('a bot message deleted from the chat (#277)', () => {
    const ERROR = 'Произошла ошибка. Попробуйте снова.';

    function stateOf(messageId: number) {
      return running.botMessageModule.getLog().find(String(TELEGRAM_ID), messageId).then(found => found!.state);
    }

    it.each([
      'Bad Request: message to edit not found',
      "Bad Request: message can't be edited",
    ])('/undo of a deleted confirmation cancels it and says so, without an error, and logs a warning — %s', async refusal => {
      const warn = jest.spyOn(winstonLogger, 'warn').mockImplementation(() => winstonLogger);
      const first = await write('кофе 25к', [coffee]);
      const second = await write('такси 18к нал', [taxi]);
      const [coffeeId] = await recordIdsOf(first);
      const [taxiId] = await recordIdsOf(second);
      deleteFromChat(second, refusal);

      const reply = await write('/undo');

      expect((await record(taxiId)).deletedAt).toBeTruthy();
      expect((await record(coffeeId)).deletedAt).toBeFalsy();
      expect(text(reply)).toBe(`Отменил последнюю запись: ${MINUS}18${NB}000${NB}сум · «Такси»`);
      expect(labels(reply)).toEqual([['Вернуть']]);
      expect(sent().map(message => message.text)).not.toContain(ERROR);
      expect(stand.has(second)).toBe(false);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('gone from the chat'),
        expect.objectContaining({ category: 'TELEGRAM', messageId: second, error: `400: ${refusal}` })
      );
    });

    it('another refusal of Telegram is not taken for a deleted message', async () => {
      const message = await write('такси 18к нал', [taxi]);
      refuseEdits(message, REFUSAL.chatNotFound);

      expect(text(await write('/undo'))).toBe(ERROR);
    });

    it('429 and a network error are still errors', async () => {
      const message = await write('такси 18к нал', [taxi]);
      refuseEdits(message, REFUSAL.tooManyRequests);
      expect(text(await write('/undo'))).toBe(ERROR);

      const other = await write('кофе 25к', [coffee]);
      refuseEdits(other, networkError('editMessageText'));
      const answers = await press(other, 'Изменить');
      expect(answers).toEqual([ERROR]);
    });

    it('«message is not modified» is still silent: no warning, no error, the press is saved', async () => {
      const warn = jest.spyOn(winstonLogger, 'warn').mockImplementation(() => winstonLogger);
      const message = await write('такси 18к нал', [taxi]);
      refuseEdits(message, REFUSAL.notModified);

      const answers = await press(message, 'Изменить');

      expect(answers).toStrictEqual([undefined]);
      expect(answers).not.toContain(ERROR);
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('gone from the chat'), expect.anything());
      expect((await running.botMessageModule.getLog().find(String(TELEGRAM_ID), message))!.mode).toBe('edit');
    });

    it('«Вернуть» under the /undo reply of a deleted confirmation brings the record back without an error', async () => {
      const message = await write('такси 18к нал', [taxi]);
      const [id] = await recordIdsOf(message);
      deleteFromChat(message);
      const reply = await write('/undo');

      const answers = await press(reply, 'Вернуть');

      expect(answers).not.toContain(ERROR);
      expect((await record(id)).deletedAt).toBeFalsy();
      expect(text(reply)).toBe('Вернул запись.');
      expect(labels(reply)).toEqual([]);
      expect(await stateOf(message)).not.toHaveProperty('undone');
      expect(await stateOf(message)).not.toHaveProperty('undoMessageId');
    });

    it('«Вернуть» under the record after its /undo reply was deleted brings it back and draws the record again', async () => {
      const message = await write('такси 18к нал', [taxi]);
      const [id] = await recordIdsOf(message);
      const reply = await write('/undo');
      deleteFromChat(reply);

      const answers = await press(message, 'Вернуть');

      expect(answers).not.toContain(ERROR);
      expect((await record(id)).deletedAt).toBeFalsy();
      expect(text(message)).not.toContain('<s>');
      expect(text(message)).toMatch(/<i>Запись возвращена\.<\/i>$/);
      expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
      expect(await stateOf(message)).not.toHaveProperty('undone');
      expect(await stateOf(message)).not.toHaveProperty('undoMessageId');
    });
  });

  describe('a button of a category, account or record that is no longer there (#277)', () => {
    async function hideCategory(name: string) {
      const category = (await running.categoryModule.getCatalog().listForUser(userId)).find(candidate => candidate.name === name)!;
      const hidden = await running.categoryModule.getUpdateCategoryUseCase().execute({ userId, categoryId: category.id, body: { isHidden: true } });
      expect(hidden.success).toBe(true);
    }

    it('a category hidden in the app: the categories are drawn again without it, and the popup says why', async () => {
      const message = await write('такси 18к нал', [taxi]);
      const [id] = await recordIdsOf(message);
      await press(message, 'Изменить');
      await press(message, 'Категорию');
      await hideCategory('Кафе');

      const answers = await press(message, 'Кафе');

      expect(answers).toEqual(['Этой категории уже нет — выберите другую.']);
      expect((await record(id)).category).toBe('Транспорт');
      expect(labels(message).flat()).not.toContain('Кафе');
      expect(labels(message).flat()).toContain('✓ Транспорт');

      await press(message, 'Продукты');
      expect((await record(id)).category).toBe('Продукты');
    });

    it('an account hidden in the app: the accounts are drawn again without it, and the popup says why', async () => {
      const accounts = await running.accountModule.getBook().listForUser(userId);
      const card = accounts.find(account => account.name === 'Карта')!;
      const cash = accounts.find(account => account.name === 'Наличные')!;
      const message = await write('обед 145к', [lunch]);
      const [id] = await recordIdsOf(message);
      await press(message, 'Изменить');
      await press(message, 'Счёт');
      const hidden = await running.accountModule.getUpdateAccountUseCase().execute({ userId, accountId: cash.id, body: { isHidden: true } });
      expect(hidden.success).toBe(true);

      const answers = await press(message, 'Наличные');

      expect(answers).toEqual(['Этого счёта уже нет — выберите другой.']);
      expect((await record(id)).accountId).toBe(card.id);
      expect(labels(message)).toEqual([['✓ Карта'], ['‹ Назад']]);
    });

    it('a record gone from the database: the message is drawn without it, and the popup says so', async () => {
      const message = await write('кофе 25к, такси 18к', [coffee, taxi]);
      const [coffeeId, taxiId] = await recordIdsOf(message);
      // Not a path of the app: a record that left the database altogether
      await running.ds.query('DELETE FROM "transactions" WHERE "id" = ?', [taxiId]);

      const answers = await press(message, `${MINUS}18${NB}000 · «Такси»`);

      expect(answers).toEqual(['Не нашёл эту запись.']);
      expect(text(message)).not.toContain('Такси');
      expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
      expect((await record(coffeeId)).deletedAt).toBeFalsy();
    });
  });

  it('keeps working after the bot restarts: the buttons, the amount question and /undo', async () => {
    const message = await write('обед с командой 145к', [lunch]);
    const [id] = await recordIdsOf(message);
    await press(message, 'Изменить');
    await press(message, 'Сумму');

    await restart();
    await write('150к');
    expect((await record(id)).amountMinor).toBe(15_000_000);

    await restart();
    await press(message, 'Изменить');
    await press(message, 'Категорию');
    await press(message, 'Продукты');
    expect((await record(id)).category).toBe('Продукты');

    await restart();
    const reply = await write('/undo');
    expect(text(reply)).toContain('«Обед с командой»');
    expect((await record(id)).deletedAt).toBeTruthy();
  });

  it('a button under a message it does not know, or of another person, changes nothing', async () => {
    const message = await write('такси 18к нал', [taxi]);
    const [id] = await recordIdsOf(message);
    await resolveUserIdToUUID('555', running.userModule);

    const answers = await pressData(message, 'r:x', { from: 555 });

    expect(answers).toEqual(['Не нашёл эту запись.']);
    expect((await record(id)).deletedAt).toBeFalsy();

    const unknown = await pressData(9999, 'r:x');
    expect(unknown).toEqual(['Не нашёл эту запись.']);
  });

  it('takes over the buttons of a confirmation sent before FT-122: «Удалить» cancels with «Вернуть»', async () => {
    plan = [taxi];
    const { transactions } = await running.capture({ userId });
    const old = stand.sentBefore('✅ <b>Записал</b>\nТакси · 18 000 сум');

    await pressData(old, `delete:${transactions[0].id}`);

    expect((await record(transactions[0].id)).deletedAt).toBeTruthy();
    expect(text(old)).toContain('Отменено — в приложении этой записи нет.');
    expect(labels(old)).toEqual([['Вернуть']]);

    const edited = stand.sentBefore('✅ <b>Записал</b>\nТакси · 18 000 сум');
    await pressData(edited, `edit:${(await running.capture({ userId })).transactions[0].id}`);
    expect(labels(edited)[0]).toEqual(['Сумму', 'Категорию']);
  });

  /**
   * #281: a quick-add button of a message sent before FT-124 pressed while the bot was down or behind a long update:
   * Telegram no longer takes an answer to the press («query is too old»). The handler answered again from its `catch`,
   * that refusal reached `bot.catch`, and the chat got «Произошла ошибка». The spinner goes by itself; the press is not
   * an error. (The stand's `pressData` fails a test whose update reaches `bot.catch`.)
   */
  describe('a quick-add button of a message sent before FT-124, pressed too late to answer (#281)', () => {
    const tooOld: Refusal = { error_code: 400, description: 'Bad Request: query is too old and response timeout expired or query ID is invalid' };

    async function cafeButton(): Promise<{ message: number; data: string }> {
      const cafe = (await running.categoryModule.getCatalog().listForUser(userId)).find(category => category.name === 'Кафе')!;
      const data = `quickadd:${cafe.id}`;
      return { message: stand.sentBefore('Выберите категорию', [[{ text: 'Кафе', callback_data: data }]]), data };
    }

    it('still asks for the amount, and says nothing of an error', async () => {
      const { message, data } = await cafeButton();
      stand.refuse('answerCallbackQuery', tooOld, { times: Infinity });

      await pressData(message, data);

      expect(sent().map(shown => shown.text)).toEqual(['Выберите категорию', 'Кафе\n\nВведите сумму:']);
    });

    it('a press that fails is only logged when Telegram refuses its answer too', async () => {
      const { message, data } = await cafeButton();
      jest.spyOn(running.categoryModule, 'getCatalog').mockImplementation(() => { throw new Error('database is closed'); });

      expect(await pressData(message, data)).toEqual(['Произошла ошибка. Попробуйте снова.']);

      stand.refuse('answerCallbackQuery', tooOld, { times: Infinity });
      await pressData(message, data);

      expect(sent().map(shown => shown.text)).toEqual(['Выберите категорию']);
    });
  });

  it('answers every press so the button does not spin', async () => {
    const message = await write('такси 18к нал', [taxi]);

    const answers = await press(message, 'Изменить');

    expect(answers).toHaveLength(1);
  });
  describe('clarifications and corrections by reply (FT-123)', () => {
    const taxiItem: ItemWithoutAmount = { description: 'такси', category: 'Транспорт', type: 'expense', date: today };
    const lunch45: PlannedRecord = { amountMinor: 4_500_000, category: 'Кафе', description: 'обед', assumed: '45' };
    const bigCoffee: PlannedRecord = { amountMinor: 2_500_000_000, category: 'Кафе', description: 'кофе' };
    const notUnderstood = 'Не нашёл, что записать.\nНапишите трату и сумму:\n'
      + `<blockquote><i>такси 18к, обед 45${NB}000 картой</i></blockquote>\n\n<i>Подробнее — /help</i>`;
    const notHeard = 'Не расслышал.\nСкажите ещё раз — что купили и сколько, например: «такси восемнадцать тысяч». Или напишите текстом.';

    async function inApp(id: string): Promise<boolean> {
      return !(await record(id)).deletedAt;
    }

    describe('«не 25, а 28»', () => {
      it('as a reply to the confirmation changes the amount and says so — as on the board', async () => {
        const message = await write('кофе 25к', [coffee]);
        const [id] = await recordIdsOf(message);

        const reply = await write('не 25, а 28', [], { replyTo: message });

        expect(running.capture).toHaveBeenCalledTimes(1);
        expect((await record(id)).amountMinor).toBe(2_800_000);
        expect(text(reply)).toBe(`Изменил: ${MINUS}28${NB}000${NB}сум · «Кофе»`);
        expect(text(message)).toContain(`<b>Расход ${MINUS}28${NB}000${NB}сум</b>`);
        expect(text(message)).toMatch(new RegExp(`<i>Сумма изменена: было 25${NB}000\\.</i>$`));
        expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
      });

      it('without a reply finds the newest record of that amount', async () => {
        const first = await write('кофе 25к', [coffee]);
        await write('такси 18к нал', [taxi]);
        const [coffeeId] = await recordIdsOf(first);

        await write('не 25 000, а 28 000');

        expect((await record(coffeeId)).amountMinor).toBe(2_800_000);
      });

      it('changes the right one of several records', async () => {
        const message = await write('кофе 25к, такси 18к', [coffee, taxi]);
        const [coffeeId, taxiId] = await recordIdsOf(message);

        await write('не 18, а 20', [], { replyTo: message });

        expect((await record(taxiId)).amountMinor).toBe(2_000_000);
        expect((await record(coffeeId)).amountMinor).toBe(2_500_000);
      });

      it('answers the open «Сумму» question too', async () => {
        const message = await write('обед с командой 145к', [lunch]);
        const [id] = await recordIdsOf(message);
        await press(message, 'Изменить');
        expect(text(message)).toMatch(new RegExp(`<i>Что изменить\\? Сумму можно и текстом: «не 145${NB}000, а …»\\.</i>$`));
        await press(message, 'Сумму');

        await write('не 145, а 150');

        expect((await record(id)).amountMinor).toBe(15_000_000);
        expect(await awaiting()).toBeNull();
      });

      it('says when no record has that amount, when the new one is not an amount, and that only amounts change so', async () => {
        await write('кофе 25к', [coffee]);

        expect(text(await write('не 99, а 28'))).toBe('Не нашёл запись на 99. Нажмите «Изменить» под нужной.');
        expect(text(await write('не 25, а 0'))).toBe('Новая сумма должна быть числом больше нуля.');
        expect(text(await write('не кафе, а транспорт'))).toBe('Так можно поменять только сумму: «не 25, а 28». Остальное — кнопка «Изменить» под записью.');
        expect(running.capture).toHaveBeenCalledTimes(1);
      });

      // No question is open after «не 25, а …»: «Напишите одну сумму» would send the next «25 300» to a new record
      it('shows how to write the correction when the new amount is two numbers (FT-224)', async () => {
        const message = await write('кофе 25к', [coffee]);
        const [id] = await recordIdsOf(message);

        expect(text(await write('не 25, а 25000 300'))).toBe('Новая сумма — одно число: «не 25, а 28».');

        expect((await record(id)).amountMinor).toBe(2_500_000);
        expect(running.capture).toHaveBeenCalledTimes(1);
        expect(await awaiting()).toBeNull();
      });

      it('asks the open «Сумму» question again when its correction is two numbers (FT-224)', async () => {
        const message = await write('кофе 25к', [coffee]);
        const [id] = await recordIdsOf(message);
        await press(message, 'Изменить');
        await press(message, 'Сумму');

        expect(text(await write('не 25, а 25000 300'))).toBe('Новая сумма — одно число: «не 25, а 28».');

        expect((await record(id)).amountMinor).toBe(2_500_000);
        expect((await awaiting())?.messageId).toBe(message);
      });

      it('a voice «не двадцать пять, а двадцать восемь» heard as digits corrects too', async () => {
        const message = await write('кофе 25к', [coffee]);
        const [id] = await recordIdsOf(message);

        await say('Не 25, а 28.');

        expect((await record(id)).amountMinor).toBe(2_800_000);
      });
    });

    describe('a guessed category', () => {
      const uzum: PlannedRecord = { amountMinor: 18_000_000, category: 'Покупки', description: 'Uzum', guessed: true };

      it('asks «Записал в «Покупки» — верно?»; «Да, верно» keeps it', async () => {
        const message = await write('uzum 180к', [uzum]);

        expect(text(message)).toMatch(/\n\nЗаписал в «Покупки» — верно\?$/);
        expect(labels(message)).toEqual([['Да, верно', 'Другая'], ['Изменить', 'Отменить']]);

        await press(message, 'Да, верно');

        expect(text(message)).toContain('Покупки · «Uzum»');
        expect(text(message)).not.toContain('верно?');
        expect(text(message)).toMatch(/<i>Категория: Покупки\.<\/i>$/);
        expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
      });

      it('«Другая» opens the categories, «‹ Назад» goes back to the question, a category answers it', async () => {
        const message = await write('uzum 180к', [uzum]);
        const [id] = await recordIdsOf(message);

        await press(message, 'Другая');
        expect(labels(message)[0]).toEqual(['Продукты', 'Кафе']);
        await press(message, '‹ Назад');
        expect(labels(message)).toEqual([['Да, верно', 'Другая'], ['Изменить', 'Отменить']]);

        await press(message, 'Другая');
        await press(message, 'Дом');

        expect((await record(id)).category).toBe('Дом');
        expect(text(message)).not.toContain('верно?');
        expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
      });

      it('a category it did not know: «Категорию не узнал», «Выбрать категорию»', async () => {
        const message = await write('стрижка 50к', [{ amountMinor: 5_000_000, category: 'Другое', description: 'стрижка', guessed: true }]);
        const [id] = await recordIdsOf(message);

        expect(text(message)).toContain('Другое · «Стрижка»');
        expect(text(message)).toMatch(/\n\nКатегорию не узнал — записал в «Другое»\.$/);
        expect(labels(message)).toEqual([['Выбрать категорию'], ['Изменить', 'Отменить']]);

        await press(message, 'Выбрать категорию');
        await press(message, 'Покупки');

        expect((await record(id)).category).toBe('Покупки');
        expect(text(message)).not.toContain('не узнал');
      });
    });

    describe('«Сколько?» for what was named without an amount', () => {
      it('asks it under the records and writes the item from the answer — as on the board', async () => {
        const message = await write('кофе 25к, такси, обед 45', [coffee, lunch45], { missing: [taxiItem] });

        expect(text(message)).toContain(`${MINUS}45${NB}000? · Кафе · «Обед»\n<i>«45» понял как 45${NB}000${NB}сум.</i>`);
        expect(text(message)).toMatch(/\n\n«Такси» — без суммы\. Сколько\? Напишите числом\.$/);
        expect(labels(message)).toEqual([
          [`${MINUS}25${NB}000 · «Кофе»`], [`${MINUS}45${NB}000 · «Обед»`], ['Пропустить «Такси»'], ['Отменить все'],
        ]);

        const answer = await write('18к нал');

        expect(running.capture).toHaveBeenCalledTimes(1);
        const [taxiId] = await recordIdsOf(answer);
        const written = await record(taxiId);
        const accounts = await running.accountModule.getBook().listForUser(userId);
        expect(written).toEqual(expect.objectContaining({ amountMinor: 1_800_000, category: 'Транспорт', description: 'такси', accountId: accounts.find(a => a.name === 'Наличные')!.id }));
        expect(text(answer)).toBe(`<b>Расход ${MINUS}18${NB}000${NB}сум</b>\nТранспорт · «Такси»\nНаличные · ${absoluteDate(today, today)}`);
        expect(text(message)).toMatch(/\n\n«Такси» — записал отдельным сообщением\.$/);
        expect(labels(message)).not.toContainEqual(['Пропустить «Такси»']);
        expect(await awaiting()).toBeNull();
      });

      it('an answer that could not be written says so and keeps the question open; the amount sent again writes it (#299)', async () => {
        const message = await write('кофе 25к, такси', [coffee], { missing: [taxiItem] });
        const create = running.transactionModule.getCreateTransactionUseCase();
        jest.spyOn(create, 'createPrepared').mockResolvedValueOnce({ success: false, error: new StorageError('Failed to create transaction') });

        const failed = await write('18к нал');

        expect(text(failed)).toBe('Не получилось записать — ничего не сохранил.\nОтправьте это сообщение ещё раз.');
        expect((await awaiting())?.messageId).toBe(message);
        expect(text(message)).toMatch(/\n\n«Такси» — без суммы\. Сколько\? Напишите числом\.$/);

        const answer = await write('18к нал');

        const [taxiId] = await recordIdsOf(answer);
        expect((await record(taxiId)).amountMinor).toBe(1_800_000);
        expect(text(message)).toMatch(/\n\n«Такси» — записал отдельным сообщением\.$/);
        expect(await awaiting()).toBeNull();
      });

      it('an answer refused for what it says names the reason, not «Произошла ошибка», and keeps the question open (#299)', async () => {
        const message = await write('кофе 25к, такси', [coffee], { missing: [taxiItem] });
        const create = running.transactionModule.getCreateTransactionUseCase();
        jest.spyOn(create, 'prepare').mockResolvedValueOnce({ success: false, error: new ValidationError('No visible account to record into', 'accountId') });

        const refused = await write('18к нал');

        expect(text(refused)).toBe('Счёта в сумах нет — добавьте его в Kapelka.');
        expect((await awaiting())?.messageId).toBe(message);
      });

      it('says «"18" понял как 18 000 сум» under the new record', async () => {
        await write('кофе 25к, такси', [coffee], { missing: [taxiItem] });

        const answer = await write('18');

        expect(text(answer)).toContain(`<b>Расход ${MINUS}18${NB}000${NB}сум</b>\n<i>«18» понял как 18${NB}000${NB}сум.</i>`);
      });

      it.each<[string, number]>([
        ['145к сума', 14_500_000],
        ['2 сума', 200],
        ['2сума', 200],
        ['145ксума', 14_500_000],
        ['145к сумов', 14_500_000],
      ])('«%s» answers it in сум: «Такси» gets the amount, no record of its own (#525)', async (reply, amountMinor) => {
        const message = await write('кофе 25к, такси', [coffee], { missing: [taxiItem] });

        const answer = await write(reply);

        expect(running.capture).toHaveBeenCalledTimes(1); // the phrase only: the answer is no phrase
        const [taxiId] = await recordIdsOf(answer);
        // What the person wrote, not the text the capture path read (#525)
        expect(await record(taxiId)).toEqual(expect.objectContaining({
          amountMinor, currency: 'UZS', description: 'такси', originalText: `такси ${reply}`,
        }));
        expect(text(message)).toMatch(/\n\n«Такси» — записал отдельным сообщением\.$/);
        expect(await awaiting()).toBeNull();
      });

      it('asks again when the answer is two numbers, and writes nothing (FT-224)', async () => {
        const message = await write('кофе 25к, такси', [coffee], { missing: [taxiItem] });

        expect(text(await write('25000 300'))).toBe(ONE_AMOUNT);

        expect(running.captureWithAmount).not.toHaveBeenCalled();
        expect(running.capture).toHaveBeenCalledTimes(1);
        expect((await awaiting())?.messageId).toBe(message);
        expect(text(message)).toMatch(/\n\n«Такси» — без суммы\. Сколько\? Напишите числом\.$/);

        const answer = await write('25 000');
        const [taxiId] = await recordIdsOf(answer);
        expect((await record(taxiId)).amountMinor).toBe(2_500_000);
        expect(await awaiting()).toBeNull();
      });

      it('any other text closes it honestly and is recorded as usual', async () => {
        const message = await write('кофе 25к, такси', [coffee], { missing: [taxiItem] });

        await write('обед 145к', [lunch]);

        expect(running.capture).toHaveBeenCalledTimes(2);
        expect(text(message)).toMatch(/\n\n«Такси» — без суммы, не записал\.$/);
        expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
        expect(await awaiting()).toBeNull();

        await write('18к');
        expect(running.capture).toHaveBeenCalledTimes(3); // a phrase of its own now
        expect(running.captureWithAmount).not.toHaveBeenCalled();
      });

      it('a command closes it too', async () => {
        const message = await write('кофе 25к, такси', [coffee], { missing: [taxiItem] });

        await write('/today');

        expect(text(message)).toContain('«Такси» — без суммы, не записал.');
        expect(await awaiting()).toBeNull();
      });

      it('«Пропустить» drops the item; only an item without an amount offers «Не записывать»', async () => {
        const several = await write('кофе 25к, такси', [coffee], { missing: [taxiItem] });
        await press(several, 'Пропустить «Такси»');
        expect(text(several)).toMatch(/\n\n«Такси» — пропустил\.$/);
        expect(await awaiting()).toBeNull();

        const alone = await write('такси', [], { missing: [taxiItem] });
        expect(text(alone)).toBe('<b>«Такси» — без суммы.</b>\nСколько? Напишите числом.');
        expect(labels(alone)).toEqual([['Не записывать']]);
        await press(alone, 'Не записывать');
        expect(text(alone)).toBe('«Такси» — пропустил.');
        expect(labels(alone)).toEqual([]);
        expect(await awaiting()).toBeNull();
      });

      it('a second tap of «Пропустить», or one drawn before an answer, skips nothing more', async () => {
        const lunchItem: ItemWithoutAmount = { description: 'обед', category: 'Кафе', type: 'expense', date: today };
        const message = await write('кофе 25к, такси, обед', [coffee], { missing: [taxiItem, lunchItem] });
        const skip = dataOf(message, 'Пропустить «Такси»');

        await pressData(message, skip);
        expect(labels(message)).toContainEqual(['Пропустить «Обед»']);
        await pressData(message, skip);

        expect(text(message)).toMatch(/«Такси» — пропустил\.\n\n«Обед» — без суммы\. Сколько\? Напишите числом\.$/);
        expect(text(message)).not.toContain('«Обед» — пропустил');
        expect(labels(message)).toContainEqual(['Пропустить «Обед»']);
        expect((await awaiting())?.messageId).toBe(message);

        // «Обед» answered: the «Пропустить «Обед»» drawn before skips nothing
        const stale = dataOf(message, 'Пропустить «Обед»');
        await write('45к');
        await pressData(message, stale);
        expect(text(message)).toMatch(/«Такси» — пропустил\.\n«Обед» — записал отдельным сообщением\.$/);
        expect(text(message)).not.toContain('«Обед» — пропустил');
      });

      it('the next item is asked with the new record, one question at a time', async () => {
        const lunchItem: ItemWithoutAmount = { description: 'обед', category: 'Кафе', type: 'expense', date: today };
        await write('такси, обед', [], { missing: [taxiItem, lunchItem] });

        const first = await write('18к');
        expect(text(first)).toMatch(/\n\n«Обед» — без суммы\. Сколько\? Напишите числом\.$/);
        expect(labels(first)).toEqual([['Изменить', 'Отменить'], ['Пропустить «Обед»']]);

        const second = await write('45к');
        expect(text(second)).toContain(`<b>Расход ${MINUS}45${NB}000${NB}сум</b>\nКафе · «Обед»`);
        expect(text(first)).toMatch(/«Обед» — записал отдельным сообщением\.$/);
        expect(await awaiting()).toBeNull();
      });

      it('reads a bare «870» for an income as 870 000 too, as «Сумму» does, and says so; «870 сум» is as written', async () => {
        const cashback: ItemWithoutAmount = { description: 'кэшбэк', category: 'Кэшбэк', type: 'income', date: today };
        await write('кэшбэк', [], { missing: [cashback] });

        const thousands = await write('870');
        expect(text(thousands)).toContain(`<b>Доход +870${NB}000${NB}сум</b>\n<i>«870» понял как 870${NB}000${NB}сум.</i>`);

        await write('кэшбэк', [], { missing: [cashback] });
        const exact = await write('870 сум');
        expect(text(exact)).toContain(`<b>Доход +870${NB}сум</b>\n`);
        expect(text(exact)).not.toContain('понял как');
      });

      it('meets the free limit like a phrase: unlike «Сумму», the answer adds a record', async () => {
        await write('кофе 25к, такси', [coffee], { missing: [taxiItem] });
        limit = { allowed: false };

        const paywall = await write('18к');

        expect(text(paywall)).toContain('Лимит записей исчерпан.');
        expect(running.captureWithAmount).not.toHaveBeenCalled();
        expect(await awaiting()).not.toBeNull(); // still asked

        limit = { allowed: true };
        expect(text(await write('18к'))).toContain('Транспорт · «Такси»');
      });

      it('waits for the answer after the bot restarts', async () => {
        await write('кофе 25к, такси', [coffee], { missing: [taxiItem] });
        await restart();

        const answer = await write('18к');

        expect(text(answer)).toContain('Транспорт · «Такси»');
      });
    });

    describe('a large amount', () => {
      it('is not written until confirmed; «Это 25 000 сум» writes it a thousand times less — as on the board', async () => {
        const message = await write('кофе 25000000', [bigCoffee]);
        const [id] = await recordIdsOf(message);

        expect(await inApp(id)).toBe(false);
        expect(text(message)).toBe(
          `<b>Сумма большая: ${MINUS}25${NB}000${NB}000${NB}сум за «Кофе».</b>\nПока не записал — сумма верная?\n\n<i>Если сумма другая — напишите её.</i>`
        );
        expect(labels(message)).toEqual([[`Это 25${NB}000${NB}сум`], ['Да, верная'], ['Не записывать']]);

        await press(message, `Это 25${NB}000${NB}сум`);

        expect(await inApp(id)).toBe(true);
        expect((await record(id)).amountMinor).toBe(2_500_000);
        expect(text(message)).toContain(`<b>Расход ${MINUS}25${NB}000${NB}сум</b>`);
        expect(text(message)).toContain(`Сумма изменена: было 25${NB}000${NB}000.`);
        expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
        expect(await awaiting()).toBeNull();
      });

      it('«Да, верная» writes it as it is; «Не записывать» leaves nothing in the app', async () => {
        const right = await write('кофе 25000000', [bigCoffee]);
        const [rightId] = await recordIdsOf(right);
        await press(right, 'Да, верная');
        expect(await inApp(rightId)).toBe(true);
        expect((await record(rightId)).amountMinor).toBe(2_500_000_000);
        expect(labels(right)).toEqual([['Изменить', 'Отменить']]);

        const wrong = await write('кофе 25000000', [bigCoffee]);
        const [wrongId] = await recordIdsOf(wrong);
        await press(wrong, 'Не записывать');
        expect(await inApp(wrongId)).toBe(false);
        expect(text(wrong)).toBe(`<s><b>Сумма большая: ${MINUS}25${NB}000${NB}000${NB}сум за «Кофе».</b></s>\n\nНе записал.`);
        expect(labels(wrong)).toEqual([]);

        // /undo does not bring it back: it goes to the record written before
        const undo = await write('/undo');
        expect(text(undo)).toContain(`${MINUS}25${NB}000${NB}000${NB}сум · «Кофе»`);
        expect(await inApp(rightId)).toBe(false);
        expect(await inApp(wrongId)).toBe(false);
      });

      describe('written by the real capture, which flags it `needsReview` (#305)', () => {
        const coffeeItem: ItemWithoutAmount = { description: 'кофе', category: 'Кафе', type: 'expense', date: today };

        /** «кофе», then «25000000» to «Сколько?»: the answer goes through the real pipeline, as a phrase does. */
        async function askLarge(): Promise<{ message: number; id: string }> {
          await write('кофе', [], { missing: [coffeeItem] });
          const message = await write('25000000');
          const [id] = await recordIdsOf(message);
          return { message, id };
        }

        it('asks the same question; «Да, верная» writes an ordinary record, with nothing left to check', async () => {
          const { message, id } = await askLarge();

          expect(running.captureWithAmount).toHaveBeenCalledTimes(1);
          expect((await record(id)).needsReview).toBe(true);
          expect(await inApp(id)).toBe(false);
          expect(text(message)).toBe(
            `<b>Сумма большая: ${MINUS}25${NB}000${NB}000${NB}сум за «Кофе».</b>\nПока не записал — сумма верная?\n\n<i>Если сумма другая — напишите её.</i>`
          );
          expect(labels(message)).toEqual([[`Это 25${NB}000${NB}сум`], ['Да, верная'], ['Не записывать']]);

          await press(message, 'Да, верная');

          expect(await inApp(id)).toBe(true);
          expect(await record(id)).toEqual(expect.objectContaining({ amountMinor: 2_500_000_000, needsReview: false }));
          expect(text(message)).toContain(`<b>Расход ${MINUS}25${NB}000${NB}000${NB}сум</b>`);
          expect(text(message)).not.toContain('Нужно проверить');
          expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
        });

        it('«Это 25 000 сум» and a typed amount leave nothing to check either', async () => {
          const fixed = await askLarge();
          await press(fixed.message, `Это 25${NB}000${NB}сум`);
          expect(await record(fixed.id)).toEqual(expect.objectContaining({ amountMinor: 2_500_000, needsReview: false }));
          expect(text(fixed.message)).not.toContain('Нужно проверить');

          const typed = await askLarge();
          await write('28000');
          expect(await record(typed.id)).toEqual(expect.objectContaining({ amountMinor: 2_800_000, needsReview: false }));
          expect(text(typed.message)).not.toContain('Нужно проверить');
        });

        it('stays to be checked when the question could not be asked and the record is written as it is', async () => {
          await write('кофе', [], { missing: [coffeeItem] });
          stand.refuse('sendMessage', networkError('sendMessage'));

          await write('25000000');

          const { transactions: [{ id }] } = await running.captureWithAmount.mock.results[0].value;
          expect(await inApp(id)).toBe(true);
          expect((await record(id)).needsReview).toBe(true);
        });

        it('keeps the flag the account put: no visible account in сум, the record went to the dollar one (#448)', async () => {
          for (const account of await running.accountModule.getBook().listForUser(userId)) {
            if (account.currency !== 'UZS') continue;
            const hidden = await running.accountModule.getUpdateAccountUseCase().execute({ userId, accountId: account.id, body: { isHidden: true } });
            if (!hidden.success) throw hidden.error;
          }
          const { message, id } = await askLarge();
          expect((await record(id)).needsReview).toBe(true);
          expect(labels(message)).toEqual([[`Это 25${NB}000${NB}сум`], ['Да, верная'], ['Не записывать']]);

          await press(message, 'Да, верная');

          expect(await inApp(id)).toBe(true);
          expect(await record(id)).toEqual(expect.objectContaining({ amountMinor: 2_500_000_000, needsReview: true }));
          expect(text(message)).toContain('Нужно проверить');
        });

        it('a record written before the rule was remembered keeps its flag: what put it is not known (#448)', async () => {
          const message = await write('кофе 25000000', [{ ...bigCoffee, flaggedBefore448: true }]);
          const [id] = await recordIdsOf(message);
          expect(await record(id)).toEqual(expect.objectContaining({ needsReview: true, originalParsing: undefined }));

          await press(message, 'Да, верная');

          expect(await inApp(id)).toBe(true);
          expect((await record(id)).needsReview).toBe(true);
        });

        it('keeps the flag the parse itself put: the answer brings the record back, still to be checked', async () => {
          const message = await write('кофе 25000000', [{ ...bigCoffee, parseFlagged: true }]);
          const [id] = await recordIdsOf(message);
          expect(await record(id)).toEqual(expect.objectContaining({ needsReview: true, originalParsing: expect.objectContaining({ needsReview: true }) }));
          expect(labels(message)).toEqual([[`Это 25${NB}000${NB}сум`], ['Да, верная'], ['Не записывать']]);

          await press(message, 'Да, верная');

          expect(await inApp(id)).toBe(true);
          expect(await record(id)).toEqual(expect.objectContaining({ amountMinor: 2_500_000_000, needsReview: true }));
          expect(text(message)).toContain('Нужно проверить');
        });
      });

      it('a second tap of «Это 25 000 сум» changes nothing more', async () => {
        const message = await write('кофе 25000000', [bigCoffee]);
        const [id] = await recordIdsOf(message);
        const fix = dataOf(message, `Это 25${NB}000${NB}сум`);

        await pressData(message, fix);
        const answers = await pressData(message, fix);

        expect((await record(id)).amountMinor).toBe(2_500_000);
        expect(await inApp(id)).toBe(true);
        expect(text(message)).toContain(`<b>Расход ${MINUS}25${NB}000${NB}сум</b>`);
        expect(text(message)).toContain(`Сумма изменена: было 25${NB}000${NB}000.`);
        expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
        expect(answers).toStrictEqual([undefined]);
      });

      it('«Не записывать» left from before «Да, верная» does not delete the written record', async () => {
        const message = await write('кофе 25000000', [bigCoffee]);
        const [id] = await recordIdsOf(message);
        const decline = dataOf(message, 'Не записывать');
        const right = dataOf(message, 'Да, верная');

        await pressData(message, right);
        await pressData(message, decline);
        await pressData(message, right);

        expect(await inApp(id)).toBe(true);
        expect((await record(id)).amountMinor).toBe(2_500_000_000);
        expect(text(message)).toContain(`<b>Расход ${MINUS}25${NB}000${NB}000${NB}сум</b>`);
        expect(text(message)).not.toContain('Не записал');
        expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
      });

      it('«Это 25 000 сум» left from before «Не записывать» brings nothing back', async () => {
        const message = await write('кофе 25000000', [bigCoffee]);
        const [id] = await recordIdsOf(message);
        const fix = dataOf(message, `Это 25${NB}000${NB}сум`);

        await press(message, 'Не записывать');
        await pressData(message, fix);

        expect(await inApp(id)).toBe(false);
        expect((await record(id)).amountMinor).toBe(2_500_000_000);
        expect(text(message)).toBe(`<s><b>Сумма большая: ${MINUS}25${NB}000${NB}000${NB}сум за «Кофе».</b></s>\n\nНе записал.`);
      });

      it('a typed amount answers it; any other text only drops the hint, the buttons stay', async () => {
        const typed = await write('кофе 25000000', [bigCoffee]);
        const [typedId] = await recordIdsOf(typed);
        const reply = await write('25000');
        expect(await inApp(typedId)).toBe(true);
        expect((await record(typedId)).amountMinor).toBe(2_500_000);
        expect(text(reply)).toBe(`Изменил: ${MINUS}25${NB}000${NB}сум · «Кофе»`);

        const ignored = await write('кофе 25000000', [bigCoffee]);
        const [ignoredId] = await recordIdsOf(ignored);
        await write('такси 18к нал', [taxi]);
        expect(text(ignored)).not.toContain('напишите её');
        expect(labels(ignored)).toHaveLength(3);
        expect(await inApp(ignoredId)).toBe(false);
        await write('25000', [coffee]);
        expect(await inApp(ignoredId)).toBe(false); // the hint is gone: «25000» was a phrase of its own
      });

      it('asks again when the typed amount is two numbers (FT-224)', async () => {
        const message = await write('кофе 25000000', [bigCoffee]);
        const [id] = await recordIdsOf(message);

        expect(text(await write('25000 300'))).toBe(ONE_AMOUNT);
        expect(await inApp(id)).toBe(false);
        expect((await awaiting())?.messageId).toBe(message);

        await write('25000');
        expect(await inApp(id)).toBe(true);
        expect((await record(id)).amountMinor).toBe(2_500_000);
      });

      it('«не 25000000, а 25000» corrects it too, after the hint is gone; another amount is not it', async () => {
        const message = await write('кофе 25000000', [bigCoffee]);
        const [id] = await recordIdsOf(message);
        await write('такси 18к нал', [taxi]); // drops the hint

        expect(text(await write('не 5, а 6', [], { replyTo: message }))).toBe('Не нашёл запись на 5. Нажмите «Изменить» под нужной.');
        await write('не 25000000, а 25000');

        expect(await inApp(id)).toBe(true);
        expect((await record(id)).amountMinor).toBe(2_500_000);
        expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
      });

      it('holds the whole message when one record of several is large; declining it writes the others', async () => {
        const message = await write('кофе 25000000, такси 18к', [bigCoffee, taxi], { missing: [] });
        const [coffeeId, taxiId] = await recordIdsOf(message);

        expect(await inApp(coffeeId)).toBe(false);
        expect(await inApp(taxiId)).toBe(false);
        expect(text(message)).toContain('Пока ничего из сообщения не записал — сумма верная?');

        await press(message, 'Не записывать');

        expect(await inApp(coffeeId)).toBe(false);
        expect(await inApp(taxiId)).toBe(true);
        expect(text(message)).toMatch(new RegExp(`\\n\\n«Кофе» на ${MINUS}25${NB}000${NB}000${NB}сум не записал\\.$`));
        expect(labels(message)).toEqual([['Изменить', 'Отменить']]);
      });

      it('is written as it is when its question cannot be remembered: the phrase is not lost', async () => {
        jest.spyOn(running.botMessageModule.getLog(), 'remember').mockRejectedValueOnce(new Error('disk full'));

        const message = await write('кофе 25000000', [bigCoffee]);

        const [{ id }] = (await running.capture.mock.results[0].value).transactions;
        expect(await inApp(id)).toBe(true);
        expect((await record(id)).amountMinor).toBe(2_500_000_000);
        expect(text(message)).toBe(`<b>Расход ${MINUS}25${NB}000${NB}000${NB}сум</b>\nКафе · «Кофе»\nКарта · ${absoluteDate(today, today)}`);
        expect(labels(message)).toEqual([]);
      });

      it('is written as it is when Telegram refuses the question', async () => {
        stand.refuse('sendMessage', networkError('sendMessage'));

        const error = await write('кофе 25000000', [bigCoffee]);

        const [{ id }] = (await running.capture.mock.results[0].value).transactions;
        expect(await inApp(id)).toBe(true);
        expect(text(error)).toBe('Произошла ошибка. Попробуйте снова.');
      });

      it('says what had no amount when a large one takes the question', async () => {
        const message = await write('кофе 25000000, такси', [bigCoffee], { missing: [taxiItem] });

        expect(text(message)).toContain('Пока не записал — сумма верная?\n«Такси» — без суммы, не записал.');
      });

      it('«Не записывать» of the one large amount keeps what had no amount in the message (#421)', async () => {
        const message = await write('кофе 25000000, такси', [bigCoffee], { missing: [taxiItem] });

        await press(message, 'Не записывать');

        expect(text(message)).toBe(
          `<s><b>Сумма большая: ${MINUS}25${NB}000${NB}000${NB}сум за «Кофе».</b></s>\n\nНе записал.\n«Такси» — без суммы, не записал.`
        );
      });

      it('holds only everyday spending in сум from 10 000 000', async () => {
        for (const planned of [
          { amountMinor: 2_500_000_000, category: 'Покупки', description: 'диван' },
          { amountMinor: 2_500_000_000, category: 'Зарплата', description: 'зарплата', type: 'income' as const },
          { amountMinor: 999_999_900, category: 'Кафе', description: 'банкет' },
        ]) {
          const message = await write('…', [planned]);
          const [id] = await recordIdsOf(message);
          expect(await inApp(id)).toBe(true);
          expect(text(message)).not.toContain('Сумма большая');
        }
      });
    });

    // #318: /undo right after a phrase is about that phrase — it used to pass by a question with nothing written
    // and cancel the record before it
    describe('/undo while a question with nothing written is open (#318)', () => {
      const breadItem: ItemWithoutAmount = { description: 'хлеб', category: 'Продукты', type: 'expense', date: today };

      it('«Сколько?»: closes it as «Не записывать», says so and cancels nothing; the next /undo goes to the record before', async () => {
        const first = await write('кофе 25к', [coffee]);
        const [coffeeId] = await recordIdsOf(first);
        const question = await write('такси', [], { missing: [taxiItem] });

        const reply = await write('/undo');

        expect(text(reply)).toBe('Не записал «Такси».');
        expect(labels(reply)).toEqual([]);
        expect(await inApp(coffeeId)).toBe(true);
        expect(text(first)).not.toContain('Отменено');
        expect(text(question)).toBe('«Такси» — пропустил.');
        expect(labels(question)).toEqual([]);
        expect(await awaiting()).toBeNull();
        // The amount written now is not the taxi's
        expect(running.captureWithAmount).not.toHaveBeenCalled();

        const again = await write('/undo');

        expect(text(again)).toBe(`Отменил последнюю запись: ${MINUS}25${NB}000${NB}сум · «Кофе»`);
        expect(await inApp(coffeeId)).toBe(false);
      });

      it('«Сколько?» of several items: none of the phrase is written, and none is asked any more', async () => {
        const question = await write('такси, хлеб', [], { missing: [taxiItem, breadItem] });

        const reply = await write('/undo');

        expect(text(reply)).toBe('Не записал «Такси», «Хлеб».');
        expect(text(question)).toBe('«Такси» — пропустил.\n«Хлеб» — пропустил.');
        expect(labels(question)).toEqual([]);
        expect(await awaiting()).toBeNull();
        expect(text(await write('/undo'))).toBe('Отменять нечего: записей из чата пока нет.');
      });

      it('a large amount: declines it, says so and cancels nothing; the next /undo goes to the record before', async () => {
        const first = await write('такси 18к нал', [taxi]);
        const [taxiId] = await recordIdsOf(first);
        const question = await write('кофе 25000000', [bigCoffee]);
        const [coffeeId] = await recordIdsOf(question);

        const reply = await write('/undo');

        expect(text(reply)).toBe('Не записал «Кофе».');
        expect(labels(reply)).toEqual([]);
        expect(await inApp(taxiId)).toBe(true);
        expect(await inApp(coffeeId)).toBe(false);
        expect(text(question)).toBe(`<s><b>Сумма большая: ${MINUS}25${NB}000${NB}000${NB}сум за «Кофе».</b></s>\n\nНе записал.`);
        expect(labels(question)).toEqual([]);
        expect(await awaiting()).toBeNull();

        const again = await write('/undo');

        expect(text(again)).toBe(`Отменил последнюю запись: ${MINUS}18${NB}000${NB}сум · «Такси»`);
        expect(await inApp(taxiId)).toBe(false);
      });

      it('a large amount among other records: nothing of the phrase is written — /undo never writes a record', async () => {
        const first = await write('обед с командой 145к', [lunch]);
        const [lunchId] = await recordIdsOf(first);
        const question = await write('кофе 25000000, такси 18к', [bigCoffee, taxi]);
        const [coffeeId, taxiId] = await recordIdsOf(question);

        const reply = await write('/undo');

        expect(text(reply)).toBe('Не записал «Кофе», «Такси».');
        expect(labels(reply)).toEqual([]);
        expect(await inApp(coffeeId)).toBe(false);
        expect(await inApp(taxiId)).toBe(false);
        expect(await inApp(lunchId)).toBe(true);
        expect(text(question)).toBe(
          `<s>${MINUS}25${NB}000${NB}000${NB}сум · «Кофе»</s>\n<s>${MINUS}18${NB}000${NB}сум · «Такси»</s>\n\nНичего из сообщения не записал.`
        );
        expect(labels(question)).toEqual([]);
        expect(await awaiting()).toBeNull();

        const again = await write('/undo');

        expect(text(again)).toBe(`Отменил последнюю запись: ${MINUS}145${NB}000${NB}сум · «Обед с командой»`);
        expect(await inApp(lunchId)).toBe(false);
        expect(await inApp(taxiId)).toBe(false);
        expect(await inApp(coffeeId)).toBe(false);
      });

      it('a large amount with an item without an amount: the reply and the message name it too (#421)', async () => {
        const milkItem: ItemWithoutAmount = { description: 'молоко', category: 'Продукты', type: 'expense', date: today };
        const question = await write('кофе 25000000, такси 18к, молоко', [bigCoffee, taxi], { missing: [milkItem] });

        const reply = await write('/undo');

        expect(text(reply)).toBe('Не записал «Кофе», «Такси», «Молоко».');
        expect(text(question)).toBe(
          `<s>${MINUS}25${NB}000${NB}000${NB}сум · «Кофе»</s>\n<s>${MINUS}18${NB}000${NB}сум · «Такси»</s>\n\n` +
          'Ничего из сообщения не записал.\n«Молоко» — без суммы, не записал.'
        );
      });

      it('/UNDO and /Undo are /undo: the open question is what they take back (#421)', async () => {
        const first = await write('кофе 25к', [coffee]);
        const [coffeeId] = await recordIdsOf(first);
        await write('такси', [], { missing: [taxiItem] });

        expect(text(await write('/UNDO'))).toBe('Не записал «Такси».');
        expect(await inApp(coffeeId)).toBe(true);

        expect(text(await write('/Undo'))).toBe(`Отменил последнюю запись: ${MINUS}25${NB}000${NB}сум · «Кофе»`);
        expect(await inApp(coffeeId)).toBe(false);
      });

      it('an old large amount among other records, its hint dropped: /undo writes none of them either', async () => {
        const first = await write('обед с командой 145к', [lunch]);
        const [lunchId] = await recordIdsOf(first);
        const question = await write('кофе 25000000, такси 18к', [bigCoffee, taxi]);
        const [coffeeId, taxiId] = await recordIdsOf(question);
        await write('/today');
        expect(await awaiting()).toBeNull();
        expect(labels(question)).toContainEqual(['Не записывать']);

        const reply = await write('/undo');

        expect(text(reply)).toBe('Не записал «Кофе», «Такси».');
        expect(await inApp(coffeeId)).toBe(false);
        expect(await inApp(taxiId)).toBe(false);
        expect(await inApp(lunchId)).toBe(true);
        expect(labels(question)).toEqual([]);

        const again = await write('/undo');

        expect(text(again)).toBe(`Отменил последнюю запись: ${MINUS}145${NB}000${NB}сум · «Обед с командой»`);
        expect(await inApp(taxiId)).toBe(false);
      });

      it('the buttons of the question left from before /undo write nothing of the phrase', async () => {
        const question = await write('кофе 25000000, такси 18к', [bigCoffee, taxi]);
        const [coffeeId, taxiId] = await recordIdsOf(question);
        const right = dataOf(question, 'Да, верная');
        const decline = dataOf(question, 'Не записывать');
        await write('/undo');

        await pressData(question, right);
        await pressData(question, decline);

        expect(await inApp(coffeeId)).toBe(false);
        expect(await inApp(taxiId)).toBe(false);
        expect(labels(question)).toEqual([]);
      });

      it('a large amount whose hint another command dropped is still declined: its buttons still wait', async () => {
        const first = await write('такси 18к нал', [taxi]);
        const [taxiId] = await recordIdsOf(first);
        const question = await write('кофе 25000000', [bigCoffee]);
        await write('/today');
        expect(await awaiting()).toBeNull();

        const reply = await write('/undo');

        expect(text(reply)).toBe('Не записал «Кофе».');
        expect(await inApp(taxiId)).toBe(true);
        expect(labels(question)).toEqual([]);
      });

      it('two questions in a row: /undo closes the second; the first was closed by the second phrase', async () => {
        const first = await write('кофе 25к', [coffee]);
        const [coffeeId] = await recordIdsOf(first);
        const taxiQuestion = await write('такси', [], { missing: [taxiItem] });
        const breadQuestion = await write('хлеб', [], { missing: [breadItem] });
        expect(text(taxiQuestion)).toBe('«Такси» — без суммы, не записал.');

        const reply = await write('/undo');

        expect(text(reply)).toBe('Не записал «Хлеб».');
        expect(text(breadQuestion)).toBe('«Хлеб» — пропустил.');
        expect(text(taxiQuestion)).toBe('«Такси» — без суммы, не записал.');
        expect(await inApp(coffeeId)).toBe(true);
        expect(await awaiting()).toBeNull();
      });

      it('a question already answered: /undo cancels the record of the answer, as before', async () => {
        const first = await write('кофе 25к', [coffee]);
        const [coffeeId] = await recordIdsOf(first);
        await write('такси', [], { missing: [taxiItem] });
        const answer = await write('18к нал');
        const [taxiId] = await recordIdsOf(answer);

        const reply = await write('/undo');

        expect(text(reply)).toBe(`Отменил последнюю запись: ${MINUS}18${NB}000${NB}сум · «Такси»`);
        expect(await inApp(taxiId)).toBe(false);
        expect(await inApp(coffeeId)).toBe(true);
      });

      it('a question already closed by «Не записывать»: /undo cancels the record before, as before', async () => {
        const first = await write('кофе 25к', [coffee]);
        const [coffeeId] = await recordIdsOf(first);
        const question = await write('такси', [], { missing: [taxiItem] });
        await press(question, 'Не записывать');

        const reply = await write('/undo');

        expect(text(reply)).toBe(`Отменил последнюю запись: ${MINUS}25${NB}000${NB}сум · «Кофе»`);
        expect(await inApp(coffeeId)).toBe(false);
      });

      it('«Сколько?» under records of the same phrase: /undo cancels those records and closes the question', async () => {
        const before = await write('обед с командой 145к', [lunch]);
        const [lunchId] = await recordIdsOf(before);
        const message = await write('кофе 25к, такси', [coffee], { missing: [taxiItem] });
        const [coffeeId] = await recordIdsOf(message);

        const reply = await write('/undo');

        expect(text(reply)).toBe(`Отменил последнюю запись: ${MINUS}25${NB}000${NB}сум · «Кофе»`);
        expect(await inApp(coffeeId)).toBe(false);
        expect(await inApp(lunchId)).toBe(true);
        expect(text(message)).toContain('«Такси» — без суммы, не записал.');
        expect(labels(message)).toEqual([['Вернуть']]);
        expect(await awaiting()).toBeNull();
      });

      it('«Сумму» asked about an older record: /undo cancels the last record and closes the question', async () => {
        const first = await write('кофе 25к', [coffee]);
        const [coffeeId] = await recordIdsOf(first);
        const second = await write('такси 18к нал', [taxi]);
        const [taxiId] = await recordIdsOf(second);
        await press(first, 'Изменить');
        await press(first, 'Сумму');

        const reply = await write('/undo');

        expect(text(reply)).toBe(`Отменил последнюю запись: ${MINUS}18${NB}000${NB}сум · «Такси»`);
        expect(await inApp(taxiId)).toBe(false);
        expect(await inApp(coffeeId)).toBe(true);
        expect(await awaiting()).toBeNull();
        expect(labels(first)[0]).toEqual(['Сумму', 'Категорию']);
      });

      it('a large amount older than the last record: /undo cancels that record first, then declines the amount', async () => {
        const question = await write('кофе 25000000', [bigCoffee]);
        const [coffeeId] = await recordIdsOf(question);
        // Not an amount: the hint goes, the buttons stay, the phrase is written
        const second = await write('такси 18к нал', [taxi]);
        const [taxiId] = await recordIdsOf(second);

        const reply = await write('/undo');

        expect(text(reply)).toBe(`Отменил последнюю запись: ${MINUS}18${NB}000${NB}сум · «Такси»`);
        expect(await inApp(taxiId)).toBe(false);
        expect(labels(question)).toContainEqual(['Не записывать']);

        const again = await write('/undo');

        expect(text(again)).toBe('Не записал «Кофе».');
        expect(await inApp(coffeeId)).toBe(false);
        expect(labels(question)).toEqual([]);
        expect(text(await write('/undo'))).toBe('Отменять нечего: записей из чата пока нет.');
      });

      it('waits for /undo after the bot restarts', async () => {
        const first = await write('кофе 25к', [coffee]);
        const [coffeeId] = await recordIdsOf(first);
        await write('такси', [], { missing: [taxiItem] });
        await restart();

        const reply = await write('/undo');

        expect(text(reply)).toBe('Не записал «Такси».');
        expect(await inApp(coffeeId)).toBe(true);
      });
    });

    describe('an amount answer after its question was deleted from the chat (#277)', () => {
      const ERROR = 'Произошла ошибка. Попробуйте снова.';
      const sentTexts = () => sent().map(message => message.text);
      const rows = async () => Number((await running.ds.query('SELECT COUNT(*) AS n FROM "transactions"'))[0].n);

      it('«Сумму»: changed once, the bot says what changed, the question closes', async () => {
        const message = await write('обед с командой 145к', [lunch]);
        const [id] = await recordIdsOf(message);
        await press(message, 'Изменить');
        await press(message, 'Сумму');
        deleteFromChat(message);

        const reply = await write('150к');

        expect(running.capture).toHaveBeenCalledTimes(1);
        expect(await rows()).toBe(1);
        expect((await record(id)).amountMinor).toBe(15_000_000);
        expect(text(reply)).toBe(`Изменил: ${MINUS}150${NB}000${NB}сум · «Обед с командой»`);
        expect(sentTexts()).not.toContain(ERROR);
        expect(await awaiting()).toBeNull();
        expect((await running.botMessageModule.getLog().find(String(TELEGRAM_ID), message))!.mode).toBe('confirm');

        // The next text is a phrase of its own, not a second answer
        await write('160к', [coffee]);
        expect((await record(id)).amountMinor).toBe(15_000_000);
      });

      it('«Сумму» by voice: changed once, no new record from the words', async () => {
        const message = await write('обед с командой 145к', [lunch]);
        const [id] = await recordIdsOf(message);
        await press(message, 'Изменить');
        await press(message, 'Сумму');
        deleteFromChat(message);

        const reply = await say('150 тысяч.', [coffee]);

        expect(await rows()).toBe(1);
        expect((await record(id)).amountMinor).toBe(15_000_000);
        expect(text(reply)).toBe(`Изменил: ${MINUS}150${NB}000${NB}сум · «Обед с командой»`);
        expect(sentTexts()).not.toContain(ERROR);
        expect(await awaiting()).toBeNull();
      });

      it('«Сколько?»: one record written and confirmed, the question closes', async () => {
        const message = await write('кофе 25к, такси', [coffee], { missing: [taxiItem] });
        deleteFromChat(message);

        const answer = await write('18к нал');

        expect(running.captureWithAmount).toHaveBeenCalledTimes(1);
        expect(await rows()).toBe(2);
        const [taxiId] = await recordIdsOf(answer);
        expect((await record(taxiId)).amountMinor).toBe(1_800_000);
        expect(text(answer)).toContain('«Такси»');
        expect(sentTexts()).not.toContain(ERROR);
        expect(await awaiting()).toBeNull();
        expect((await running.botMessageModule.getLog().find(String(TELEGRAM_ID), message))!.state.missing).toBeUndefined();
      });

      it('a large amount: the typed amount writes the held record once', async () => {
        const message = await write('кофе 25000000', [bigCoffee]);
        const [id] = await recordIdsOf(message);
        deleteFromChat(message);

        const reply = await write('25000');

        expect(await rows()).toBe(1);
        expect((await record(id)).deletedAt).toBeFalsy();
        expect((await record(id)).amountMinor).toBe(2_500_000);
        expect(text(reply)).toBe(`Изменил: ${MINUS}25${NB}000${NB}сум · «Кофе»`);
        expect(sentTexts()).not.toContain(ERROR);
        expect(await awaiting()).toBeNull();
      });
    });

    it('says in italics right under the amount that «45» was read as 45 000', async () => {
      const message = await write('обед 45', [lunch45]);

      expect(text(message)).toBe(
        `<b>Расход ${MINUS}45${NB}000${NB}сум</b>\n<i>«45» понял как 45${NB}000${NB}сум.</i>\nКафе · «Обед»\nКарта · ${absoluteDate(today, today)}`
      );
    });

    it('says with an example what to write when it found nothing, and when it heard nothing', async () => {
      expect(text(await write('привет'))).toBe(notUnderstood);
      expect(text(await say(''))).toBe(notHeard);
      // Heard, but nothing in it to write: as for a text of the same words (board «Бот · не понял, не расслышал»)
      expect(text(await say('привет, как дела'))).toBe(notUnderstood);
    });
  });
});
