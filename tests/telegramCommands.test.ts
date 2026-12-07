import 'reflect-metadata';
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
import { SqliteUserDataEraser } from '../src/modules/user/infrastructure/persistence/SqliteUserDataEraser';
import { NotificationModule } from '../src/modules/notification/notificationModule';
import { SqliteNotificationLogRepository } from '../src/modules/notification/infrastructure/SqliteNotificationLogRepository';
import { BOT_COMMANDS, setCommandMenu } from '../src/delivery/messaging/telegram/handlers/commandHandlers';
import { RU } from '../src/delivery/messaging/telegram/i18n/ru';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { REFUSAL, StandButton, TelegramStand } from './helpers/telegramStand';

/**
 * FT-124: /start and /help say what the boards «Бот · первое сообщение» and «Бот · меню команд» say; /today and
 * /month count with the totals service of FT-103, so their numbers are Home's; the menu is set with setMyCommands;
 * commands that left the bot with Д2 and Д3 answer «Такой команды нет». The bot is the one `startTelegramBot`
 * assembles, on the real Telegraf (#280): Telegraf finds the command — by its entity, and only one to this bot.
 */

const NB = ' ';
const TELEGRAM_ID = 597843119;
const BASE_URL = 'https://miniapp.test';

interface Reply { text: string; keyboard: StandButton[][] }

describe('bot commands (FT-124)', () => {
  /** Migrated once for the describe block, each test on its own copy (#515). */
  const migrated = prepareDatabaseOnce();
  let db: TestDatabase;
  let transactionModule: TransactionModule;
  let userModule: UserModule;
  let notificationModule: NotificationModule;
  let accountModule: AccountModule;
  /** The user's USD rate in minor units (12 800,00 сум), or none yet. */
  let rateMinor: number | null;
  let stand: TelegramStand;
  /** What the capture is given: a text that is not a command goes there. */
  const capture = jest.fn();
  let owner: string;

  /** The person writes in the chat; the bot's answers, as Telegram keeps them. */
  async function send(text: string): Promise<Reply[]> {
    return (await stand.write(text)).map(({ text: body, keyboard }) => ({ text: body, keyboard }));
  }

  async function record(date: string, category: string, sum: number, type: 'expense' | 'income' = 'expense', extra: Record<string, unknown> = {}) {
    const created = await transactionModule.getCreateTransactionUseCase().execute({
      userId: owner, amountMinor: sum * 100, category, type, description: category, date, source: 'telegram', ...extra,
    } as any);
    if (!created.success) throw created.error;
  }

  /** A record in dollars on the user's dollar account: «наушники 55$». */
  async function dollars(date: string, category: string, usd: number, type: 'expense' | 'income' = 'expense', extra: Record<string, unknown> = {}) {
    const account = await accountModule.getCreateAccountUseCase().execute({
      userId: owner, body: { name: `Доллары ${date} ${category}`, kind: 'cash', currency: 'USD', openingDate: '2026-09-01' },
    });
    if (!account.success) throw account.error;
    await record(date, category, usd, type, { currency: 'USD', accountId: account.data.id, ...extra });
  }

  /** Home's month tile and a day's total: GET /api/transactions/totals. */
  async function homeExpenses(from: string, to: string): Promise<number> {
    const totals = await transactionModule.getPeriodTotalsUseCase().execute({ userId: owner, query: { from, to } });
    if (!totals.success) throw totals.error;
    return totals.data.expenseMinor;
  }

  beforeEach(async () => {
    // 19:20 in Tashkent on 14 October; only the clock is fake
    jest.useFakeTimers({
      now: new Date('2026-10-14T14:20:00.000Z'),
      doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'hrtime', 'performance'],
    });
    jest.spyOn(AppConfig, 'getWebAppUrl').mockReturnValue(BASE_URL);
    db = await migrated.open();
    const ds = db.dataSource;
    const categoryModule = new CategoryModule(new SqliteCategoryRepository(ds));
    accountModule = new AccountModule(new SqliteAccountRepository(ds), undefined, new SqliteAccountMoveRepository(ds));
    transactionModule = new TransactionModule(new SqliteTransactionRepository(ds));
    transactionModule.setCategoryResolver(categoryModule.getCatalog());
    transactionModule.setAccountResolver(accountModule.getBook());
    rateMinor = 1_280_000;
    transactionModule.setUsdRateSource({ effectiveUsdRate: async () => (rateMinor === null ? null : { rateMinor, source: 'cbu' }) });
    userModule = new UserModule(new SqliteUserRepository(ds), new SqliteUserSettingsRepository(ds), undefined, new SqliteUserDataEraser(ds));
    notificationModule = new NotificationModule(new SqliteNotificationLogRepository(ds), { transactionModule, userModule });
    owner = (await userModule.getGetOrCreateUserUseCase().execute({ telegramId: String(TELEGRAM_ID) })).id;

    capture.mockReset().mockResolvedValue({ transactions: [], debts: [] });
    stand = new TelegramStand({ id: TELEGRAM_ID, first_name: 'Shukur' });
    stand.install();
    stand.start({ transactionModule, userModule, notificationModule, quickCaptureModule: { getQuickCaptureService: () => ({ capture }) } });
  });

  afterEach(async () => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    await db.close();
  });

  it('/start: what Kapelka is and how to write, with «Открыть Kapelka ↗» to Home', async () => {
    const [greeting, ...rest] = await send('/start');

    expect(rest).toEqual([]);
    expect(greeting.text).toBe([
      '<b>Это Kapelka — учёт расходов и доходов.</b>',
      'Пишите траты прямо сюда, как в заметках:',
      '<blockquote><i>кофе 25к, такси 18к нал</i></blockquote>',
      '',
      'Можно голосом. Всё сразу попадёт в приложение.',
      '',
      '<i>Команды — «/» в поле ввода.</i>',
    ].join('\n'));
    expect(greeting.keyboard).toEqual([[expect.objectContaining({ text: 'Открыть Kapelka ↗', web_app: { url: `${BASE_URL}/` } })]]);
  });

  it('/help: how to write and the commands, no buttons', async () => {
    const [help, ...rest] = await send('/help');

    expect(rest).toEqual([]);
    expect(help).toEqual({
      text: [
        '<b>Как записывать</b>',
        'Трата и сумма: «такси 18к», «обед 45 000 картой».'.replace('45 000', `45${NB}000`),
        'Несколько сразу — через запятую.',
        'Доход: «зарплата 12,5 млн». Доллары: «наушники 55$».',
        'Не сегодня — добавьте «вчера» или дату.',
        'Поменять сумму — напишите «не 25, а 28».',
        '',
        '/today — итоги дня',
        '/month — траты за месяц',
        '/undo — отменить последнюю запись или вопрос бота',
        '/delete_my_data — удалить все мои данные',
      ].join('\n'),
      keyboard: [],
    });
  });

  // #773: asked first; «Оставить» deletes nothing, «Удалить всё» deletes the person's records and the user row
  it('/delete_my_data asks first, «Оставить» keeps everything, «Удалить всё» deletes it', async () => {
    await record('2026-10-14', 'Продукты', 186_400);
    const records = () => db.dataSource.query('SELECT COUNT(*) AS n FROM transactions WHERE userId = ?', [owner]);

    const [question] = await stand.write('/delete_my_data');
    expect(question.text).toBe(RU.deleteData.question);
    expect(stand.labelsOf(question.id)).toEqual([['Удалить всё', 'Оставить']]);
    await stand.press(question.id, 'Оставить');
    expect(stand.textOf(question.id)).toBe('Хорошо, ничего не удалил.');
    expect(await records()).toEqual([{ n: 1 }]);

    const [again] = await stand.write('/delete_my_data');
    await stand.press(again.id, 'Удалить всё');

    expect(stand.textOf(again.id)).toBe('Готово: все ваши данные удалены.\nЕсли захотите начать заново — просто напишите трату.');
    expect(stand.labelsOf(again.id)).toEqual([]);
    expect(await records()).toEqual([{ n: 0 }]);
    expect(await db.dataSource.query('SELECT COUNT(*) AS n FROM users WHERE id = ?', [owner])).toEqual([{ n: 0 }]);
  });

  it('/today: the day as Home counts it, the 3 largest categories and the month', async () => {
    await record('2026-09-05', 'Продукты', 200_000);
    await record('2026-10-13', 'Кафе', 145_000);
    await record('2026-10-14', 'Продукты', 186_400);
    await record('2026-10-14', 'Транспорт', 24_000);
    await record('2026-10-14', 'Зарплата', 12_500_000, 'income');

    const [today] = await send('/today');

    expect(await homeExpenses('2026-10-14', '2026-10-14')).toBe(21_040_000);
    expect(await homeExpenses('2026-10-01', '2026-10-31')).toBe(35_540_000);
    expect(today.text).toBe([
      `<b>Итоги дня · 14${NB}октября</b>`,
      `Потрачено 210${NB}400${NB}сум · 2 записи`,
      '',
      `Продукты · 186${NB}400`,
      `Транспорт · 24${NB}000`,
      '',
      `С начала октября — 355${NB}400${NB}сум, на 155${NB}400${NB}сум больше, чем за 1–14 сентября.`,
    ].join('\n'));
    expect(today.keyboard).toEqual([[expect.objectContaining({ text: 'Открыть Kapelka ↗' })]]);
  });

  // The records of a period are read by their days, YYYY-MM-DD, and the day is Tashkent's (#275)
  it('/today and /month at midnight: 23:59 is still 31 October, 00:01 is 1 November', async () => {
    await record('2026-10-31', 'Кафе', 45_000);
    await record('2026-11-01', 'Транспорт', 18_000);

    jest.setSystemTime(new Date('2026-10-31T18:59:00.000Z')); // 23:59 in Tashkent
    const [lastDay] = await send('/today');
    const [october] = await send('/month');
    expect(lastDay.text.split('\n').slice(0, 2)).toEqual([`<b>Итоги дня · 31${NB}октября</b>`, `Потрачено 45${NB}000${NB}сум · 1 запись`]);
    expect(october.text.split('\n')[0]).toBe('<b>Октябрь · 1–31</b>');
    expect(october.text).toContain(`Кафе · 45${NB}000`);
    expect(october.text).not.toContain('Транспорт');

    jest.setSystemTime(new Date('2026-10-31T19:01:00.000Z')); // 00:01 on 1 November in Tashkent
    const [firstDay] = await send('/today');
    const [november] = await send('/month');
    expect(firstDay.text.split('\n').slice(0, 2)).toEqual([`<b>Итоги дня · 1${NB}ноября</b>`, `Потрачено 18${NB}000${NB}сум · 1 запись`]);
    expect(november.text.split('\n')[0]).toBe('<b>Ноябрь · 1</b>');
    expect(november.text).toContain(`Транспорт · 18${NB}000`);
    expect(november.text).not.toContain('Кафе');
  });

  // users.timezone is read by nothing since #275: in Kiritimati (UTC+14) it is already 15 October
  it('/today is Tashkent\'s day, whatever users.timezone holds', async () => {
    await db.dataSource.query('UPDATE users SET timezone = ? WHERE id = ?', ['Pacific/Kiritimati', owner]);
    await record('2026-10-14', 'Кафе', 45_000);

    const [today] = await send('/today');

    expect(today.text.split('\n')[0]).toBe(`<b>Итоги дня · 14${NB}октября</b>`);
  });

  it('without HTTPS — WEB_APP_URL=http://localhost:3000 of `npm run dev` — /start, /today and /month go out without links (#278)', async () => {
    jest.spyOn(AppConfig, 'getWebAppUrl').mockReturnValue('http://localhost:3000');
    await record('2026-10-14', 'Транспорт', 24_000);

    const [greeting] = await send('/start');
    const [today] = await send('/today');
    const [month] = await send('/month');

    expect(greeting.text).toContain('<b>Это Kapelka — учёт расходов и доходов.</b>');
    expect(today.text).toContain(`<b>Итоги дня · 14${NB}октября</b>`);
    expect(month.text).toContain('<b>Октябрь · 1–14</b>');
    expect([greeting.keyboard, today.keyboard, month.keyboard]).toEqual([[], [], []]);
  });

  describe('/today with dollars and records awaiting review: Home\'s numbers, every expense counted', () => {
    beforeEach(async () => {
      await record('2026-09-05', 'Продукты', 200_000);
      await record('2026-10-02', 'Продукты', 600_000);
    });

    it('dollars at the rate are in the total, marked «≈» as on the analytics screen', async () => {
      await record('2026-10-14', 'Транспорт', 24_000);
      await dollars('2026-10-14', 'Покупки', 55);

      const [today] = await send('/today');

      // 55 × 12 800 = 704 000 сум
      expect(await homeExpenses('2026-10-14', '2026-10-14')).toBe(72_800_000);
      expect(today.text).toBe([
        `<b>Итоги дня · 14${NB}октября</b>`,
        `Потрачено ≈${NB}728${NB}000${NB}сум · 2 записи`,
        '',
        `Покупки · ≈${NB}704${NB}000`,
        `Транспорт · 24${NB}000`,
        '',
        `С начала октября — ≈${NB}1${NB}328${NB}000${NB}сум, на 1${NB}128${NB}000${NB}сум больше, чем за 1–14 сентября.`,
      ].join('\n'));
    });

    it('without a rate the dollars are left out of the total but not of the count', async () => {
      rateMinor = null;
      await record('2026-10-14', 'Транспорт', 24_000);
      await dollars('2026-10-14', 'Покупки', 55);

      const [today] = await send('/today');

      expect(await homeExpenses('2026-10-14', '2026-10-14')).toBe(2_400_000);
      expect(today.text).toBe([
        `<b>Итоги дня · 14${NB}октября</b>`,
        `Потрачено 24${NB}000${NB}сум · 2 записи`,
        'Доллары не вошли: курса пока нет.',
        '',
        `Транспорт · 24${NB}000`,
        '',
        `С начала октября — 624${NB}000${NB}сум, на 424${NB}000${NB}сум больше, чем за 1–14 сентября.`,
      ].join('\n'));
    });

    it('dollar income without a rate says nothing under «Потрачено»', async () => {
      rateMinor = null;
      await record('2026-10-14', 'Транспорт', 24_000);
      await dollars('2026-10-14', 'Фриланс', 300, 'income');

      const [today] = await send('/today');

      expect(today.text).toContain(`Потрачено 24${NB}000${NB}сум · 1 запись\n\n`);
      expect(today.text).not.toContain('Доллары не вошли');
    });

    it('a day of dollar expenses only, without a rate: no «Трат не было.»', async () => {
      rateMinor = null;
      await dollars('2026-10-14', 'Покупки', 55);

      const [today] = await send('/today');

      expect(today.text).toBe([
        `<b>Итоги дня · 14${NB}октября</b>`,
        'Доллары не вошли: курса пока нет.',
        '',
        `С начала октября — 600${NB}000${NB}сум, на 400${NB}000${NB}сум больше, чем за 1–14 сентября.`,
      ].join('\n'));
    });

    it('records awaiting review are named apart, never «Трат не было.»', async () => {
      await record('2026-10-14', 'Покупки', 45_000, 'expense', { needsReview: true });
      // «наушники 55$» to check, and no rate to count it at
      rateMinor = null;
      await dollars('2026-10-14', 'Покупки', 55, 'expense', { needsReview: true });

      const [today] = await send('/today');

      expect(await homeExpenses('2026-10-14', '2026-10-14')).toBe(0);
      expect(today.text).toBe([
        `<b>Итоги дня · 14${NB}октября</b>`,
        'Нужно проверить в Kapelka: 2 записи — пока не в итогах.',
        '',
        `С начала октября — 600${NB}000${NB}сум, на 400${NB}000${NB}сум больше, чем за 1–14 сентября.`,
      ].join('\n'));
    });

    it('a day of income only: «Трат не было.»', async () => {
      await record('2026-10-14', 'Зарплата', 12_500_000, 'income');

      const [today] = await send('/today');

      expect(today.text.split('\n').slice(0, 2)).toEqual([`<b>Итоги дня · 14${NB}октября</b>`, 'Трат не было.']);
    });

    it('/month: «≈» on the total and on the categories with dollars inside', async () => {
      await record('2026-10-14', 'Транспорт', 24_000);
      await dollars('2026-10-14', 'Покупки', 55);

      const [month] = await send('/month');

      expect(await homeExpenses('2026-10-01', '2026-10-31')).toBe(132_800_000);
      expect(month.text).toBe([
        '<b>Октябрь · 1–14</b>',
        `Потрачено ≈${NB}1${NB}328${NB}000${NB}сум — на 1${NB}128${NB}000${NB}сум больше, чем за 1–14 сентября.`,
        '',
        `Покупки · ≈${NB}704${NB}000`,
        `Продукты · 600${NB}000`,
        `Транспорт · 24${NB}000`,
      ].join('\n'));
    });

    it('/month without a rate: the dollars are left out and it says so', async () => {
      rateMinor = null;
      await dollars('2026-10-14', 'Покупки', 55);

      const [month] = await send('/month');

      expect(month.text).toBe([
        '<b>Октябрь · 1–14</b>',
        `Потрачено 600${NB}000${NB}сум — на 400${NB}000${NB}сум больше, чем за 1–14 сентября.`,
        'Доллары не вошли: курса пока нет.',
        '',
        `Продукты · 600${NB}000`,
      ].join('\n'));
    });
  });

  it('/today without records today: «Записей пока нет.», no question and no buttons', async () => {
    const [today] = await send('/today');

    expect(today).toEqual({ text: `<b>Итоги дня · 14${NB}октября</b>\nЗаписей пока нет.`, keyboard: [] });
  });

  it('/month: Home\'s month tile against the same days of September, the 3 largest, «Открыть аналитику ↗»', async () => {
    await record('2026-09-03', 'Продукты', 900_000);
    await record('2026-09-20', 'Дом', 1_000_000);
    await record('2026-10-02', 'Продукты', 600_000);
    await record('2026-10-05', 'Дом', 450_000);
    await record('2026-10-09', 'Кафе', 92_000);
    await record('2026-10-14', 'Транспорт', 24_000);
    // A rent planned for later this month counts, as on Home's tile
    await record('2026-10-30', 'Дом', 1_000_000);

    const [month] = await send('/month');

    expect(await homeExpenses('2026-10-01', '2026-10-31')).toBe(216_600_000);
    expect(month.text).toBe([
      '<b>Октябрь · 1–14</b>',
      `Потрачено 2${NB}166${NB}000${NB}сум — на 1${NB}266${NB}000${NB}сум больше, чем за 1–14 сентября.`,
      '',
      `Дом · 1${NB}450${NB}000`,
      `Продукты · 600${NB}000`,
      `Кафе · 92${NB}000`,
    ].join('\n'));
    expect(month.keyboard).toEqual([[expect.objectContaining({ text: 'Открыть аналитику ↗', web_app: { url: `${BASE_URL}/analytics` } })]]);
  });

  it('/month in a month without spending says so', async () => {
    const [month] = await send('/month');

    expect(month.text).toBe('<b>Октябрь · 1–14</b>\nТрат в октябре пока нет.');
  });

  it('/stats, the month before FT-124, answers as /month', async () => {
    await record('2026-10-02', 'Продукты', 600_000);

    expect(await send('/stats')).toEqual(await send('/month'));
  });

  it('the menu: /today, /month, /undo, /help, /start with the board\'s words, set with setMyCommands', async () => {
    expect(BOT_COMMANDS).toEqual([
      { command: 'today', description: 'Итоги дня' },
      { command: 'month', description: 'Траты за месяц' },
      { command: 'undo', description: 'Отменить последнюю запись или вопрос' },
      { command: 'help', description: 'Как записывать' },
      { command: 'start', description: 'Что умеет бот' },
    ]);
    // The bot sets it as it starts
    expect(stand.calls).toContainEqual({ method: 'setMyCommands', payload: { commands: BOT_COMMANDS } });
    // Every command of the menu answers, none with «Такой команды нет»
    for (const { command } of BOT_COMMANDS) {
      const answers = await send(`/${command}`);
      expect(answers).not.toEqual([]);
      expect(answers.map(answer => answer.text)).not.toContain(RU.commands.unknown);
    }

    const telegram = { setMyCommands: jest.fn().mockResolvedValue(true) };
    await setCommandMenu(telegram as any);
    expect(telegram.setMyCommands).toHaveBeenCalledWith(BOT_COMMANDS);
  });

  // #421, #612: Telegraf compares a string trigger case by case; a command's name in any case is that command
  it.each([
    ['/Today', '/today'],
    ['/MONTH', '/month'],
    ['/Start', '/start'],
  ])('%s answers as %s', async (written, command) => {
    await record('2026-10-14', 'Продукты', 600_000);

    const answers = await send(written);

    expect(answers.map(answer => answer.text)).not.toContain(RU.commands.unknown);
    expect(answers).toEqual(await send(command));
  });

  it('a menu Telegram refuses does not stop the bot', async () => {
    await expect(setCommandMenu({ setMyCommands: jest.fn().mockRejectedValue(new Error('network')) } as any)).resolves.toBeUndefined();
    await expect(setCommandMenu({} as any)).resolves.toBeUndefined();
  });

  it.each(['/budget', '/week', '/weekly', '/transactions', '/whatever'])(
    '%s: «Такой команды нет. Список — /help» (budgets left the bot with Д2, the weekly review and the list with the design)',
    async (text) => {
      expect(await send(text)).toEqual([{ text: 'Такой команды нет. Список — /help', keyboard: [] }]);
    }
  );

  // #309: it was dropped in silence — the text handler skipped every text that starts with «/». A handler that threw
  // would fail the test here: the stand does not let an error reach bot.catch unnoticed
  it('a text that only starts with «/» is not taken for a command: it goes to the capture as any phrase', async () => {
    const replies = await send('/ 25к кофе');

    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledWith(expect.objectContaining({ text: '/ 25к кофе' }));
    expect(replies.map(reply => reply.text)).toEqual([RU.capture.notUnderstood]);
  });

  describe('a chat that no longer takes the bot’s messages (#309)', () => {
    /** What the bot tried to send, refused or not. */
    const sendAttempts = () => stand.calls.filter(call => call.method === 'sendMessage');

    it('a phrase whose answer Telegram refuses with 403 is not answered again with «Произошла ошибка»', async () => {
      stand.refuse('sendMessage', REFUSAL.blocked, { times: 3 });

      // A delivery fails the test if anything reached bot.catch
      await stand.write('такси 18к');

      expect(capture).toHaveBeenCalledTimes(1);
      expect(sendAttempts()).toHaveLength(1);
    });

    it('bot.catch does not answer Telegram’s 403', async () => {
      // /help's answer and its own «Произошла ошибка» are refused; the second refusal comes out of the handler
      stand.refuse('sendMessage', REFUSAL.blocked, { times: 3 });

      await stand.write('/help', { botCatch: 'allow' });

      expect(stand.caught).toHaveLength(1);
      expect(sendAttempts()).toHaveLength(2);
    });
  });

  it('a command named with the bot answers as the command itself', async () => {
    await record('2026-10-14', 'Транспорт', 24_000);

    const [today] = await send('/today@KapelkaBot');

    expect(today.text).toContain('Итоги дня');
    expect(await send('/today@KapelkaBot')).toEqual(await send('/today'));
    expect(capture).not.toHaveBeenCalled();
  });
});
