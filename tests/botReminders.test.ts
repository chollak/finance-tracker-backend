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
import { AuditModule } from '../src/modules/audit/auditModule';
import { SqliteAuditRepository } from '../src/modules/audit/infrastructure/SqliteAuditRepository';
import { SqliteGoalRepository } from '../src/modules/audit/infrastructure/SqliteGoalRepository';
import { AuditView } from '../src/modules/audit/application/auditViews';
import { NotificationModule } from '../src/modules/notification/notificationModule';
import { SqliteNotificationLogRepository } from '../src/modules/notification/infrastructure/SqliteNotificationLogRepository';
import { reminderSender } from '../src/delivery/messaging/telegram/handlers/reminderHandlers';
import { Result } from '../src/shared/domain/types/Result';
import { prototypeRecords } from './helpers/auditPrototype';
import { TelegramAccess, telegramAccess } from '../src/shared/domain/access/telegramAccess';
import { DatabaseFile, databaseFileAt, prepareDatabaseOnce } from './helpers/testDatabase';
import { ApiCall, REFUSAL, SentMessage, StandButton, TelegramStand } from './helpers/telegramStand';
import { captureLogLines, levelOf, LogCapture } from './helpers/logLines';

/**
 * FT-133 end to end on a real SQLite file (board «Бот · напоминания», BotNotice.md): a goal is told once at 80% of its
 * limit and once when it is exceeded; a subscription the day before its charge when «Напомнить» was pressed; the audit
 * on the 1st at the chosen time, and «Позже» brings it back once. Every notice goes out at most once — a second tick or
 * a restart does not repeat it — and only while its setting is on. The text is drawn by the bot's own sender into the
 * stand's chats (`tests/helpers/telegramStand.ts`); the buttons are pressed through the bot `startTelegramBot`
 * assembles (#294).
 */

const NB = ' ';
const TELEGRAM_ID = '597843119';
const BASE_URL = 'https://miniapp.test';
const AUDIT_URL = `${BASE_URL}/audit`;

function unwrap<T>(result: Result<T>): T {
  if (!result.success) throw result.error;
  return result.data;
}

const spendings = (n: number) => {
  const mod10 = n % 10;
  const mod100 = n % 100;
  const word = mod10 === 1 && mod100 !== 11 ? 'трата' : mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? 'траты' : 'трат';
  return `${n} ${word}`;
};

/** What a press did to the message: every answer, and each edit the bot asked for with what Telegram answered it. */
interface Pressed {
  answers: Array<string | undefined>;
  /** editMessageText: the text and what came with it. */
  texts: Array<{ text: string; extra: any; call: ApiCall }>;
  /** editMessageReplyMarkup: the keyboard. */
  markups: Array<{ markup: any; call: ApiCall }>;
}

describe('goal, subscription and audit reminders in the bot (FT-133)', () => {
  /** The test's copy of the audited file, opened again on a restart. */
  let db: DatabaseFile;
  let clock: Date;
  /** Telegram: the chats of the users, kept across restarts of the bot. */
  let stand: TelegramStand;

  /** What the bot sent, in every chat, oldest first, as it sent it. */
  const sent = (): SentMessage[] => stand.sent();

  /** Telegram refuses every message with `error` — the request never got through, say — until `null`. */
  function refuse(error: Error | null): void {
    stand.stopRefusing('sendMessage');
    if (error) stand.refuse('sendMessage', error, { times: Infinity });
  }

  interface Running {
    ds: DataSource;
    transactionModule: TransactionModule;
    userModule: UserModule;
    auditModule: AuditModule;
    notificationModule: NotificationModule;
  }
  let running: Running;
  let owner: string;

  /** The owner of the board's records in the file `audited` prepares (#237). */
  let auditedOwner: string;

  /** The modules of the bot's process over `ds`, with ALLOWED_TELEGRAM_IDS when given (FT-153). */
  function modulesOver(ds: DataSource, access?: TelegramAccess): Running {
    const categoryModule = new CategoryModule(new SqliteCategoryRepository(ds));
    const accountModule = new AccountModule(new SqliteAccountRepository(ds), undefined, new SqliteAccountMoveRepository(ds));
    const transactionModule = new TransactionModule(new SqliteTransactionRepository(ds));
    transactionModule.setCategoryResolver(categoryModule.getCatalog());
    transactionModule.setAccountResolver(accountModule.getBook());
    const userModule = new UserModule(new SqliteUserRepository(ds), new SqliteUserSettingsRepository(ds));
    const periodTotals = transactionModule.getPeriodTotalsService();
    const auditModule = new AuditModule({
      audits: new SqliteAuditRepository(ds),
      goals: new SqliteGoalRepository(ds),
      sources: {
        recordsBetween: (userId, from, to) => transactionModule.getRepository().getByUserIdAndDateRange(userId, from, to),
        firstRecordDate: userId => transactionModule.getRepository().findFirstRecordDate(userId),
        categories: userId => categoryModule.getCatalog().listForUser(userId),
        usdRateMinor: (userId, records) => periodTotals.usdRateFor(userId, records),
      },
      now: () => clock,
    });
    const notificationModule = new NotificationModule(
      new SqliteNotificationLogRepository(ds),
      { transactionModule, userModule, auditModule, access },
      () => clock
    );
    return { ds, transactionModule, userModule, auditModule, notificationModule };
  }

  /** The bot's process over the test's file: its modules and the bot over them; the reminders' ticks are the test's. */
  async function start(access?: TelegramAccess): Promise<Running> {
    const started = modulesOver(await db.open(), access);
    stand.start({ transactionModule: started.transactionModule, userModule: started.userModule, notificationModule: started.notificationModule });
    return started;
  }

  /** The bot process stops and starts again over the same file, with ALLOWED_TELEGRAM_IDS when given (FT-153). */
  async function restart(access?: TelegramAccess): Promise<void> {
    await running.ds.destroy();
    running = await start(access);
  }

  /** The clock reads this time in Tashkent (UTC+5). */
  function at(date: string, time: string): void {
    clock = new Date(`${date}T${time}:00+05:00`);
  }

  async function record(date: string, category: string, sum: number, note: string) {
    const created = await running.transactionModule.getCreateTransactionUseCase().execute({
      userId: owner, amountMinor: sum * 100, category, type: 'expense', description: note, date, source: 'telegram',
    } as any);
    if (!created.success) throw created.error;
    return created.data;
  }

  const audit = (today: string): Promise<AuditView> => running.auditModule.getCurrentAuditUseCase().execute({ userId: owner, today }).then(unwrap);
  const goalNamed = async (name: string) => (await new SqliteGoalRepository(running.ds).findByUserId(owner)).find(goal => goal.name === name);

  /**
   * The board's months (August, September, October 1–14) and the audit of September held on 14 October: «Такси» is
   * extra — «Вдвое меньше», a limit of 102 000 сум from the audit day; «Кинопоиск» is a subscription to cancel; the rest
   * is needed. Written once for the whole file, in `beforeAll` (#237): the 197 records through the use case were ~80% of
   * the suite's time, and written in each of the 33 tests they went over Jest's 5 s once the machine was loaded.
   */
  async function recordTheBoardAndAudit(): Promise<void> {
    for (const row of prototypeRecords()) await record(row.date, row.categoryName, row.amountMinor / 100, row.note);
    at('2026-10-14', '14:00');
    let view = await audit('2026-10-14');
    for (const candidate of view.candidates) {
      const decision = candidate.name === 'Такси' || candidate.name === 'Кинопоиск' ? 'extra' : 'need';
      view = unwrap(await running.auditModule.getDecideAuditCandidateUseCase().execute({
        userId: owner, auditId: view.id!, candidateId: candidate.id, body: { decision }, today: '2026-10-14',
      }));
    }
    unwrap(await running.auditModule.getFinishAuditUseCase().execute({ userId: owner, auditId: view.id!, today: '2026-10-14' }));
  }

  /**
   * Where every test starts: 14 October after the audit. The bot starts over the test's own copy of the file audited in
   * `beforeAll` — as if it was restarted after the audit — so no test sees another's records or notices.
   */
  async function auditedOnOctober14(): Promise<void> {
    at('2026-10-14', '14:00');
    running = await start();
    owner = auditedOwner;
  }

  /** «Напомнить 2 ноября» under «Кинопоиск» on the audit's result. */
  async function remindAboutKinopoisk(today = '2026-10-14') {
    const goal = (await goalNamed('Кинопоиск'))!;
    return unwrap(await running.auditModule.getUpdateGoalUseCase().execute({ userId: owner, goalId: goal.id, body: { subscription: 'remind' }, today }));
  }

  async function save(patch: Record<string, unknown>) {
    unwrap(await running.userModule.getUpdateUserSettingsUseCase().execute({ userId: owner, patch } as any));
  }

  async function tick() {
    return running.notificationModule.getReminders()!.tick(reminderSender(stand.telegram));
  }

  const outcomes = async () => (await tick()).map(result => `${result.kind}:${result.outcome}`);

  /**
   * A button under a message the bot sent, pressed by the person through the bot — the button as the message had it
   * when sent: pressed again after an edit, it is a stale keyboard or a double tap.
   */
  async function press(message: SentMessage, label: string): Promise<Pressed> {
    const data = message.keyboard.flat().find(button => button.text === label)!.callback_data!;
    const before = stand.calls.length;
    const answers = await stand.pressData(message.messageId, data);
    const edits = stand.calls.slice(before).filter(call => call.payload.message_id === message.messageId);
    return {
      answers,
      texts: edits.filter(call => call.method === 'editMessageText').map(call => {
        const { chat_id: _chat, message_id: _message, inline_message_id: _inline, text, ...extra } = call.payload;
        return { text, extra, call };
      }),
      markups: edits.filter(call => call.method === 'editMessageReplyMarkup').map(call => ({ markup: call.payload.reply_markup, call })),
    };
  }

  /** What the message became after a press: its text and its buttons. */
  function edited(pressed: Pressed): { text: string; keyboard: StandButton[][] } {
    const [{ text, extra }] = pressed.texts;
    return { text, keyboard: extra.reply_markup.inline_keyboard };
  }

  /**
   * The board's months and the audit, written once for the file (#237). Writing three months of records through the
   * use case is legitimately long for a hook — ~0.4 s on an idle Mac, over 5 s per test under load — so this setup
   * alone gets a longer budget (prepareDatabaseOnce); every test keeps Jest's 5 s.
   */
  const audited = prepareDatabaseOnce(async auditedFile => {
    at('2026-08-01', '09:00');
    const prepared = databaseFileAt(auditedFile);
    running = modulesOver(await prepared.open());
    owner = (await running.userModule.getGetOrCreateUserUseCase().execute({ telegramId: TELEGRAM_ID, firstName: 'Shukur' })).id;
    await recordTheBoardAndAudit();
    await prepared.closeAll();
    auditedOwner = owner;
  });

  beforeEach(() => {
    db = audited.newFile();
    stand = new TelegramStand({ id: Number(TELEGRAM_ID), first_name: 'Shukur' });
    stand.install();
    jest.spyOn(AppConfig, 'getWebAppUrl').mockReturnValue(BASE_URL);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await db.remove();
  });

  describe('a goal', () => {
    it('at 80% of its limit: the board\'s message, once — not on the next tick, not after a restart', async () => {
      await auditedOnOctober14();
      await record('2026-10-20', 'Транспорт', 30_000, 'Такси');
      at('2026-10-20', '12:00');
      expect(await tick()).toEqual([]);

      await record('2026-10-27', 'Транспорт', 30_000, 'Такси');
      at('2026-10-27', '12:30');
      const goal = (await goalNamed('Такси'))!;
      expect(await tick()).toEqual([{ userId: owner, kind: 'goal_near', period: goal.id, outcome: 'sent' }]);
      expect(sent()).toHaveLength(1);
      expect(sent()[0].chatId).toBe(TELEGRAM_ID);
      expect(sent()[0].text).toBe([
        `<b>Цель «Такси»: 84${NB}000 из 102${NB}000${NB}сум</b>`,
        `До конца октября по лимиту осталось 18${NB}000${NB}сум.`,
        '',
        '<i>Напишу ещё раз, только если лимит будет превышен.</i>',
      ].join('\n'));
      expect(sent()[0].keyboard).toEqual([[expect.objectContaining({ text: 'Открыть цели ↗', web_app: { url: AUDIT_URL } })]]);

      at('2026-10-27', '12:31');
      expect(await tick()).toEqual([]);
      await restart();
      await record('2026-10-28', 'Транспорт', 10_000, 'Такси');
      at('2026-10-28', '12:00');
      expect(await tick()).toEqual([]);
      expect(sent()).toHaveLength(1);
    });

    it('without HTTPS — WEB_APP_URL=http://localhost:3000 — comes without «Открыть цели ↗» (#278)', async () => {
      jest.spyOn(AppConfig, 'getWebAppUrl').mockReturnValue('http://localhost:3000');
      await auditedOnOctober14();
      await record('2026-10-20', 'Транспорт', 30_000, 'Такси');
      await record('2026-10-27', 'Транспорт', 30_000, 'Такси');
      at('2026-10-27', '12:30');
      const goal = (await goalNamed('Такси'))!;

      expect(await tick()).toEqual([{ userId: owner, kind: 'goal_near', period: goal.id, outcome: 'sent' }]);
      expect(sent()).toHaveLength(1);
      expect(sent()[0].text).toContain('<b>Цель «Такси»');
      expect(sent()[0].keyboard).toEqual([]);
    });

    it('only to the users on ALLOWED_TELEGRAM_IDS (FT-153)', async () => {
      await auditedOnOctober14();
      await record('2026-10-27', 'Транспорт', 60_000, 'Такси');
      at('2026-10-27', '12:30');

      await restart(telegramAccess(['111']));
      expect(await tick()).toEqual([]);
      expect(sent()).toEqual([]);

      await restart(telegramAccess([TELEGRAM_ID]));
      expect(await outcomes()).toEqual(['goal_near:sent']);
      expect(sent().map(message => message.chatId)).toEqual([TELEGRAM_ID]);
    });

    /** The owner's Telegram id in `users` rewritten as given: rows the resolver did not write (#255). */
    const ownerTelegramIdIs = (telegramId: string) => running.ds.query('UPDATE users SET telegram_id = ? WHERE id = ?', [telegramId, owner]);

    it('only to a Telegram chat, by the rule of ALLOWED_TELEGRAM_IDS: `0` or a number from 2^53 on gets nothing (#255)', async () => {
      await auditedOnOctober14();
      await record('2026-10-27', 'Транспорт', 60_000, 'Такси');
      at('2026-10-27', '12:30');

      // The regex before let both through, and the bot wrote to chats no Telegram user has
      for (const telegramId of ['0', '9007199254740993']) {
        await ownerTelegramIdIs(telegramId);
        expect(await tick()).toEqual([]);
      }
      expect(stand.calls.filter(call => call.method === 'sendMessage')).toEqual([]);
    });

    it('a Telegram id with leading zeros is its chat without them, as the list reads it (#255)', async () => {
      await auditedOnOctober14();
      await record('2026-10-27', 'Транспорт', 60_000, 'Такси');
      at('2026-10-27', '12:30');
      await ownerTelegramIdIs(`00${TELEGRAM_ID}`);

      expect(await outcomes()).toEqual(['goal_near:sent']);
      expect(sent().map(message => message.chatId)).toEqual([TELEGRAM_ID]);
    });

    it('with ALLOWED_TELEGRAM_IDS set, a row with leading zeros is the listed id, as the list reads it (#255)', async () => {
      await auditedOnOctober14();
      await record('2026-10-27', 'Транспорт', 60_000, 'Такси');
      at('2026-10-27', '12:30');
      await ownerTelegramIdIs(`00${TELEGRAM_ID}`);

      await restart(telegramAccess(['111']));
      expect(await tick()).toEqual([]);

      await restart(telegramAccess([TELEGRAM_ID]));
      expect(await outcomes()).toEqual(['goal_near:sent']);
      expect(sent().map(message => message.chatId)).toEqual([TELEGRAM_ID]);
    });

    it('over its limit: once more, by how much; the 80% message never comes after it', async () => {
      await auditedOnOctober14();
      await record('2026-10-27', 'Транспорт', 60_000, 'Такси');
      at('2026-10-27', '12:30');
      expect(await outcomes()).toEqual(['goal_near:sent']);

      await record('2026-10-29', 'Транспорт', 26_000, 'Такси домой');
      at('2026-10-29', '19:00');
      expect(await outcomes()).toEqual(['goal_over:sent']);
      expect(sent()[1].text).toBe([
        `<b>Цель «Такси»: 110${NB}000 из 102${NB}000${NB}сум</b>`,
        `Лимит до конца октября превышен на 8${NB}000${NB}сум.`,
        '',
        '<i>Больше об этой цели в октябре не напишу.</i>',
      ].join('\n'));

      await restart();
      at('2026-10-30', '12:00');
      expect(await tick()).toEqual([]);
      expect(sent()).toHaveLength(2);
    });

    it('straight over the limit: one message about the excess; back under it later, no 80% message', async () => {
      await auditedOnOctober14();
      const taxi = await record('2026-10-25', 'Транспорт', 90_000, 'Такси');
      at('2026-10-25', '12:00');
      expect(await outcomes()).toEqual(['goal_over:sent']);

      unwrap(await running.transactionModule.getDeleteTransactionUseCase().execute({ id: taxi }));
      await record('2026-10-26', 'Транспорт', 60_000, 'Такси');
      at('2026-10-26', '12:00');
      expect(await tick()).toEqual([]);
      expect(sent()).toHaveLength(1);
    });

    it('in the daytime: a goal crossed at night is told in the morning', async () => {
      await auditedOnOctober14();
      await record('2026-10-27', 'Транспорт', 60_000, 'Такси');
      at('2026-10-27', '23:10');
      expect(await tick()).toEqual([]);
      at('2026-10-28', '09:59');
      expect(await tick()).toEqual([]);
      at('2026-10-28', '10:00');
      expect(await outcomes()).toEqual(['goal_near:sent']);
    });

    it('a goal whose month is over is not told; «Отказаться» and a subscription have no limit to tell', async () => {
      await auditedOnOctober14();
      await record('2026-10-31', 'Транспорт', 90_000, 'Такси');
      at('2026-11-01', '10:00');
      expect((await tick()).filter(result => result.kind.startsWith('goal'))).toEqual([]);
    });
  });

  describe('a subscription', () => {
    it('with «Напомнить»: the day before the charge at 10:00, the board\'s message, once', async () => {
      await auditedOnOctober14();
      expect((await remindAboutKinopoisk()).subscription).toMatchObject({ state: 'remind', remindOn: '2026-11-02', nextChargeOn: '2026-11-03' });
      const goal = (await goalNamed('Кинопоиск'))!;

      at('2026-11-02', '09:59');
      expect((await tick()).filter(result => result.kind === 'subscription')).toEqual([]);
      at('2026-11-02', '10:00');
      expect((await tick()).filter(result => result.kind === 'subscription')).toEqual([
        { userId: owner, kind: 'subscription', period: `${goal.id}:2026-11-02`, outcome: 'sent' },
      ]);
      const reminder = sent().find(message => message.text.includes('Кинопоиск'))!;
      expect(reminder.text).toBe([
        `<b>3${NB}ноября Кинопоиск спишет 50${NB}000${NB}сум</b>`,
        'В ревизии вы решили отменить подписку. Отменить можно только в самом сервисе.',
      ].join('\n'));
      expect(reminder.keyboard).toEqual([[
        expect.objectContaining({ text: 'Отменено', callback_data: `n:sub:ok:${goal.id}` }),
        expect.objectContaining({ text: 'Оставить', callback_data: `n:sub:keep:${goal.id}` }),
      ]]);

      await restart();
      at('2026-11-02', '18:00');
      expect((await tick()).filter(result => result.kind === 'subscription')).toEqual([]);
      at('2026-11-03', '10:00');
      expect((await tick()).filter(result => result.kind === 'subscription')).toEqual([]);
      expect(sent().filter(message => message.text.includes('Кинопоиск'))).toHaveLength(1);
    });

    it('without «Напомнить», or after «Уже отменено», the bot says nothing', async () => {
      await auditedOnOctober14();
      at('2026-11-02', '10:00');
      expect((await tick()).filter(result => result.kind === 'subscription')).toEqual([]);

      const goal = (await goalNamed('Кинопоиск'))!;
      await remindAboutKinopoisk();
      unwrap(await running.auditModule.getUpdateGoalUseCase().execute({ userId: owner, goalId: goal.id, body: { subscription: 'cancelled' }, today: '2026-10-20' }));
      at('2026-11-02', '11:00');
      expect((await tick()).filter(result => result.kind === 'subscription')).toEqual([]);
    });

    it('«Отменено»: the goal is answered as in the app, the message says it is done', async () => {
      await auditedOnOctober14();
      await remindAboutKinopoisk();
      at('2026-11-02', '10:00');
      await tick();
      const reminder = sent().find(message => message.text.includes('Кинопоиск'))!;

      at('2026-11-02', '10:05');
      const pressed = await press(reminder, 'Отменено');
      expect(pressed.answers).toHaveLength(1);
      expect(edited(pressed)).toEqual({
        text: `<b>Кинопоиск: подписка отменена</b>\nМинус 50${NB}000${NB}сум в месяц. Цель из ревизии выполнена.`,
        keyboard: [],
      });
      expect(await goalNamed('Кинопоиск')).toMatchObject({ subscriptionState: 'cancelled', cancelledOn: '2026-11-02', remindOn: null });
    });

    it('«Оставить»: the goal is taken off, the spending counts as needed — the next audit leaves it out', async () => {
      await auditedOnOctober14();
      await remindAboutKinopoisk();
      at('2026-11-02', '10:00');
      await tick();
      const reminder = sent().find(message => message.text.includes('Кинопоиск'))!;
      expect((await audit('2026-11-02')).candidates.map(candidate => candidate.name)).toContain('Кинопоиск');

      at('2026-11-02', '10:05');
      const pressed = await press(reminder, 'Оставить');
      expect(edited(pressed)).toEqual({
        text: '<b>Кинопоиск остаётся</b>\nЦель «отменить» снята. Подписка снова попадёт в ревизию, только если подорожает.',
        keyboard: [],
      });
      expect(await goalNamed('Кинопоиск')).toBeUndefined();
      const september = (await new SqliteAuditRepository(running.ds).findByUserId(owner)).find(entry => entry.month === '2026-09')!;
      expect(september.items.find(item => item.name === 'Кинопоиск')).toMatchObject({ decision: 'need' });
      expect((await audit('2026-11-02')).candidates.map(candidate => candidate.name)).not.toContain('Кинопоиск');
    });

    it('a button under a goal that is gone: the buttons go, nothing is changed', async () => {
      await auditedOnOctober14();
      await remindAboutKinopoisk();
      at('2026-11-02', '10:00');
      await tick();
      const reminder = sent().find(message => message.text.includes('Кинопоиск'))!;
      await press(reminder, 'Оставить');

      const again = await press(reminder, 'Отменено');
      expect(again.texts).toEqual([]);
      expect(again.markups.map(edit => edit.markup)).toContainEqual({ inline_keyboard: [] });
      expect(again.answers).toContain('Этой цели уже нет');
    });
  });

  describe('the audit', () => {
    it('on the 1st at 10:00: «Ревизия октября готова», how many wait, «Открыть ревизию ↗» and «Позже» — once', async () => {
      await auditedOnOctober14();
      at('2026-11-01', '09:59');
      expect((await tick()).filter(result => result.kind === 'audit')).toEqual([]);

      at('2026-11-01', '10:00');
      expect((await tick()).filter(result => result.kind === 'audit')).toEqual([{ userId: owner, kind: 'audit', period: '2026-10', outcome: 'sent' }]);
      const left = (await audit('2026-11-01')).summary.left;
      expect(left).toBeGreaterThan(0);
      const call = sent().find(message => message.text.startsWith('<b>Ревизия'))!;
      expect(call.text).toBe(`<b>Ревизия октября готова</b>\n${spendings(left)} на проверку — пара минут.`);
      expect(call.keyboard).toEqual([
        [expect.objectContaining({ text: 'Открыть ревизию ↗', web_app: { url: AUDIT_URL } })],
        [expect.objectContaining({ text: 'Позже', callback_data: `n:later:2026-10:${left}` })],
      ]);

      at('2026-11-01', '10:01');
      expect((await tick()).filter(result => result.kind.startsWith('audit'))).toEqual([]);
      await restart();
      at('2026-11-01', '20:00');
      expect((await tick()).filter(result => result.kind.startsWith('audit'))).toEqual([]);
      at('2026-11-02', '10:00');
      expect((await tick()).filter(result => result.kind.startsWith('audit'))).toEqual([]);
      expect(sent().filter(message => message.text.startsWith('<b>Ревизия'))).toHaveLength(1);
    });

    it('at the chosen time; not at all when «Звать на ревизию» is off', async () => {
      await auditedOnOctober14();
      await save({ auditTime: '19:00' });
      at('2026-11-01', '18:59');
      expect((await tick()).filter(result => result.kind === 'audit')).toEqual([]);
      at('2026-11-01', '19:00');
      expect((await tick()).filter(result => result.kind === 'audit').map(result => result.outcome)).toEqual(['sent']);

      await save({ auditEnabled: false });
      at('2026-12-01', '19:00');
      expect((await tick()).filter(result => result.kind === 'audit')).toEqual([]);
      expect(sent().filter(message => message.text.startsWith('<b>Ревизия'))).toHaveLength(1);
    });

    it('nothing to call to: already done that morning, or before a whole month of records', async () => {
      await auditedOnOctober14();
      at('2026-11-01', '09:00');
      const opened = await audit('2026-11-01');
      await running.auditModule.getDecideAuditCandidateUseCase().execute({
        userId: owner, auditId: opened.id!, candidateId: opened.candidates[0].id, body: { decision: 'need' }, today: '2026-11-01',
      });
      unwrap(await running.auditModule.getFinishAuditUseCase().execute({ userId: owner, auditId: opened.id!, today: '2026-11-01' }));

      at('2026-11-01', '10:00');
      expect((await tick()).filter(result => result.kind === 'audit')).toEqual([{ userId: owner, kind: 'audit', period: '2026-10', outcome: 'skipped' }]);
      expect(sent().filter(message => message.text.startsWith('<b>Ревизия'))).toEqual([]);

      stand.chatWith(597843120);
      const newcomer = (await running.userModule.getGetOrCreateUserUseCase().execute({ telegramId: '597843120', firstName: 'New' })).id;
      await running.transactionModule.getCreateTransactionUseCase().execute({
        userId: newcomer, amountMinor: 2_500_000, category: 'Кафе', type: 'expense', description: 'Кофе', date: '2026-11-20', source: 'telegram',
      } as any);
      at('2026-12-01', '10:00');
      expect((await tick()).filter(result => result.userId === newcomer && result.kind === 'audit').map(result => result.outcome)).toEqual(['skipped']);
      expect(sent().filter(message => message.chatId === '597843120')).toEqual([]);
    });

    it('«Позже»: the call says when it comes again; it comes the next day at the same time, once, without «Позже»', async () => {
      await auditedOnOctober14();
      at('2026-11-01', '10:00');
      await tick();
      const call = sent().find(message => message.text.startsWith('<b>Ревизия'))!;
      const left = (await audit('2026-11-01')).summary.left;

      at('2026-11-01', '10:05');
      const pressed = await press(call, 'Позже');
      expect(edited(pressed)).toEqual({
        text: `<b>Ревизия октября готова</b>\n${spendings(left)} на проверку — пара минут.\n\n<i>Напомню 2${NB}ноября в 10:00, один раз.</i>`,
        keyboard: [[expect.objectContaining({ text: 'Открыть ревизию ↗', web_app: { url: AUDIT_URL } })]],
      });

      at('2026-11-01', '21:00');
      expect((await tick()).filter(result => result.kind.startsWith('audit'))).toEqual([]);
      await restart();
      at('2026-11-02', '09:59');
      expect((await tick()).filter(result => result.kind.startsWith('audit'))).toEqual([]);
      at('2026-11-02', '10:00');
      expect((await tick()).filter(result => result.kind.startsWith('audit'))).toEqual([
        { userId: owner, kind: 'audit_again', period: '2026-10', outcome: 'sent' },
      ]);
      const again = sent().filter(message => message.text.startsWith('<b>Ревизия')).slice(-1)[0];
      expect(again.text).toBe(`<b>Ревизия октября готова</b>\n${spendings(left)} на проверку — пара минут.\n\n<i>Больше не напомню — ревизия ждёт на главной.</i>`);
      expect(again.keyboard).toEqual([[expect.objectContaining({ text: 'Открыть ревизию ↗' })]]);

      // «Позже» once more on the first message: nothing new is promised or sent
      at('2026-11-02', '10:30');
      const second = await press(call, 'Позже');
      expect(edited(second).text).toContain(`Напомню 2${NB}ноября в 10:00, один раз.`);
      at('2026-11-03', '10:00');
      expect((await tick()).filter(result => result.kind.startsWith('audit'))).toEqual([]);
      expect(sent().filter(message => message.text.startsWith('<b>Ревизия'))).toHaveLength(2);
    });

    it('«Позже», then the audit done or «Звать на ревизию» off: no second call', async () => {
      await auditedOnOctober14();
      at('2026-11-01', '10:00');
      await tick();
      const call = sent().find(message => message.text.startsWith('<b>Ревизия'))!;
      at('2026-11-01', '10:05');
      await press(call, 'Позже');

      await save({ auditEnabled: false });
      at('2026-11-02', '10:00');
      expect((await tick()).filter(result => result.kind.startsWith('audit'))).toEqual([]);

      await save({ auditEnabled: true });
      const opened = await audit('2026-11-02');
      await running.auditModule.getDecideAuditCandidateUseCase().execute({
        userId: owner, auditId: opened.id!, candidateId: opened.candidates[0].id, body: { decision: 'need' }, today: '2026-11-02',
      });
      unwrap(await running.auditModule.getFinishAuditUseCase().execute({ userId: owner, auditId: opened.id!, today: '2026-11-02' }));
      at('2026-11-02', '11:00');
      expect((await tick()).filter(result => result.kind.startsWith('audit')).map(result => result.outcome)).toEqual(['skipped']);
      expect(sent().filter(message => message.text.startsWith('<b>Ревизия'))).toHaveLength(1);
    });

    it('«Позже» while «Звать на ревизию» is off promises nothing; under last month\'s audit it only drops the button', async () => {
      await auditedOnOctober14();
      at('2026-11-01', '10:00');
      await tick();
      const call = sent().find(message => message.text.startsWith('<b>Ревизия'))!;

      await save({ auditEnabled: false });
      at('2026-11-01', '10:05');
      const off = await press(call, 'Позже');
      expect(edited(off).text).not.toContain('Напомню');
      expect(edited(off).keyboard).toEqual([[expect.objectContaining({ text: 'Открыть ревизию ↗' })]]);

      at('2026-12-01', '08:00');
      const closed = await press(call, 'Позже');
      expect(closed.texts).toEqual([]);
      expect(closed.markups.map(edit => edit.markup)).toContainEqual({ inline_keyboard: [[expect.objectContaining({ text: 'Открыть ревизию ↗' })]] });
      expect(closed.answers).toContain('Эта ревизия уже закрыта');
    });

    it('«Позже» that fails — the user is not looked up — answers the press, so its spinner stops; nothing changes (#443)', async () => {
      await auditedOnOctober14();
      at('2026-11-01', '10:00');
      await tick();
      const call = sent().find(message => message.text.startsWith('<b>Ревизия'))!;
      jest.spyOn(SqliteUserRepository.prototype, 'getOrCreate').mockRejectedValue(new Error('SQLITE_BUSY: database is locked'));

      at('2026-11-01', '10:05');
      const failed = await press(call, 'Позже');

      expect(failed.answers).toEqual(['Не получилось — попробуйте ещё раз']);
      expect(failed.texts).toEqual([]);
      expect(failed.markups).toEqual([]);
    });

    it('without HTTPS — WEB_APP_URL=http://localhost:3000 — the call and «Позже» go without «Открыть ревизию ↗» (#278)', async () => {
      jest.spyOn(AppConfig, 'getWebAppUrl').mockReturnValue('http://localhost:3000');
      await auditedOnOctober14();
      at('2026-11-01', '10:00');

      expect((await tick()).filter(result => result.kind === 'audit').map(result => result.outcome)).toEqual(['sent']);
      const call = sent().find(message => message.text.startsWith('<b>Ревизия'))!;
      expect(call.keyboard).toEqual([[expect.objectContaining({ text: 'Позже' })]]);

      at('2026-11-01', '10:05');
      const later = await press(call, 'Позже');
      expect(edited(later).text).toContain(`Напомню 2${NB}ноября в 10:00, один раз.`);
      expect(edited(later).keyboard).toEqual([]);
      // Telegram took it: no button it refuses off HTTPS (#278)
      expect(later.texts[0].call.refusedWith).toBeUndefined();

      // Under last month's audit «Позже» only drops its button: editMessageReplyMarkup, no link either. The message has
      // had no buttons since the first «Позже», so Telegram answers «not modified» — not a refusal of an off-HTTPS link
      at('2026-12-01', '08:00');
      const closed = await press(call, 'Позже');
      expect(closed.markups.map(edit => edit.markup)).toContainEqual({ inline_keyboard: [] });
      expect(closed.markups[0].call.refusedWith).toMatchObject({ response: REFUSAL.notModified });
    });
  });

  /**
   * A press on a reminder that is already what the press would make it — a double tap, a stale keyboard: Telegram
   * answers «message is not modified». That is not a failure: nothing goes to the log as an error, and the press is
   * answered once — a second answer Telegram refuses (#402).
   */
  describe('a press that changes nothing (#402)', () => {
    let logs: LogCapture;
    beforeEach(() => { logs = captureLogLines(); });
    afterEach(() => logs.restore());

    const errors = async () => (await logs.lines()).filter(line => levelOf(line) === 'error');

    async function kinopoiskReminder(): Promise<SentMessage> {
      await auditedOnOctober14();
      await remindAboutKinopoisk();
      at('2026-11-02', '10:00');
      await tick();
      at('2026-11-02', '10:05');
      return sent().find(message => message.text.includes('Кинопоиск'))!;
    }

    it('a subscription button under a goal that is gone, pressed twice', async () => {
      const reminder = await kinopoiskReminder();
      await press(reminder, 'Оставить');
      await press(reminder, 'Отменено');

      const again = await press(reminder, 'Отменено');
      expect(again.markups.map(edit => edit.call.refusedWith)).toEqual([expect.objectContaining({ response: REFUSAL.notModified })]);
      expect(again.answers).toEqual(['Этой цели уже нет']);
      expect(await errors()).toEqual([]);
    });

    it('«Отменено» pressed twice', async () => {
      const reminder = await kinopoiskReminder();
      await press(reminder, 'Отменено');

      const again = await press(reminder, 'Отменено');
      expect(again.answers).toHaveLength(1);
      expect(again.texts.map(edit => edit.call.refusedWith)).toEqual([expect.objectContaining({ response: REFUSAL.notModified })]);
      expect(await errors()).toEqual([]);
    });

    it('«Позже» pressed twice the same day', async () => {
      await auditedOnOctober14();
      at('2026-11-01', '10:00');
      await tick();
      const call = sent().find(message => message.text.startsWith('<b>Ревизия'))!;
      at('2026-11-01', '10:05');
      await press(call, 'Позже');

      const again = await press(call, 'Позже');
      expect(again.texts.map(edit => edit.call.refusedWith)).toEqual([expect.objectContaining({ response: REFUSAL.notModified })]);
      expect(again.answers).toHaveLength(1);
      expect(await errors()).toEqual([]);
    });

    it('«Позже» under last month\'s audit, pressed twice', async () => {
      await auditedOnOctober14();
      at('2026-11-01', '10:00');
      await tick();
      const call = sent().find(message => message.text.startsWith('<b>Ревизия'))!;
      at('2026-12-01', '08:00');
      await press(call, 'Позже');

      const again = await press(call, 'Позже');
      expect(again.markups.map(edit => edit.call.refusedWith)).toEqual([expect.objectContaining({ response: REFUSAL.notModified })]);
      expect(again.answers).toEqual(['Эта ревизия уже закрыта']);
      expect(await errors()).toEqual([]);
    });
  });

  describe('«Цели и подписки» off', () => {
    it('no goal alert and no subscription reminder; switched on again, what is due that day comes', async () => {
      await auditedOnOctober14();
      await remindAboutKinopoisk();
      await save({ goalAlertsEnabled: false });
      await record('2026-10-27', 'Транспорт', 60_000, 'Такси');
      at('2026-10-27', '12:30');
      expect(await tick()).toEqual([]);
      at('2026-11-02', '10:00');
      expect((await tick()).filter(result => result.kind === 'subscription')).toEqual([]);

      await save({ goalAlertsEnabled: true });
      at('2026-11-02', '10:01');
      expect((await tick()).filter(result => result.kind === 'subscription').map(result => result.outcome)).toEqual(['sent']);
    });
  });

  it('Telegram refuses (the bot is blocked): kept as failed, not tried again', async () => {
    await auditedOnOctober14();
    await record('2026-10-27', 'Транспорт', 60_000, 'Такси');
    // The reminders name the chat by a string: blocked is blocked all the same
    stand.block(TELEGRAM_ID);
    at('2026-10-27', '12:30');
    expect(await outcomes()).toEqual(['goal_near:failed']);

    stand.unblock(TELEGRAM_ID);
    at('2026-10-27', '12:31');
    expect(await tick()).toEqual([]);
    expect(sent()).toEqual([]);
  });

  /** What Telegraf's fetch throws when the request did not get through. */
  const networkError = (code: string) =>
    Object.assign(new Error(`request to https://api.telegram.org/bot123:[REDACTED]/sendMessage failed, reason: ${code}`), {
      name: 'FetchError', type: 'system', code, errno: code,
    });

  /** What `notifications_log` keeps about the owner's notice. */
  const logEntry = (kind: 'goal_near' | 'goal_over' | 'subscription' | 'audit', period: string) =>
    new SqliteNotificationLogRepository(running.ds).find(owner, kind, period);

  it('no network (the Mac woke without it): tried again the next minute; a reset connection is not (FT-144)', async () => {
    await auditedOnOctober14();
    const goal = (await goalNamed('Такси'))!;
    await record('2026-10-27', 'Транспорт', 60_000, 'Такси');
    refuse(networkError('ENOTFOUND'));
    at('2026-10-27', '12:30');
    expect(await outcomes()).toEqual(['goal_near:retry']);
    expect(await logEntry('goal_near', goal.id)).toMatchObject({ status: 'not_sent', attempts: 1, error: expect.stringContaining('ENOTFOUND') });

    refuse(null);
    at('2026-10-27', '12:31');
    expect(await outcomes()).toEqual(['goal_near:sent']);
    expect(await logEntry('goal_near', goal.id)).toMatchObject({ status: 'sent', attempts: 2 });
    at('2026-10-27', '12:32');
    expect(await tick()).toEqual([]);
    expect(sent()).toHaveLength(1);

    await record('2026-10-28', 'Транспорт', 60_000, 'Такси');
    refuse(networkError('ECONNRESET'));
    at('2026-10-28', '12:30');
    expect(await outcomes()).toEqual(['goal_over:failed']);
    refuse(null);
    at('2026-10-28', '12:31');
    expect(await tick()).toEqual([]);
    expect(sent()).toHaveLength(1);
  });

  it('straight over the limit with no network: the excess is told once it is back, never the 80% (FT-144)', async () => {
    await auditedOnOctober14();
    await record('2026-10-25', 'Транспорт', 90_000, 'Такси');
    refuse(networkError('EAI_AGAIN'));
    at('2026-10-25', '12:00');
    expect(await outcomes()).toEqual(['goal_over:retry']);

    refuse(null);
    at('2026-10-25', '12:01');
    expect(await outcomes()).toEqual(['goal_over:sent']);
    at('2026-10-25', '12:02');
    expect(await tick()).toEqual([]);
    expect(sent()).toHaveLength(1);
  });

  describe('a reminder that did not leave (FT-164)', () => {
    it('a goal with no network all day comes the next day in the daytime; the attempts survive a restart', async () => {
      await auditedOnOctober14();
      const goal = (await goalNamed('Такси'))!;
      await record('2026-10-27', 'Транспорт', 60_000, 'Такси');
      refuse(networkError('ENOTFOUND'));
      at('2026-10-27', '12:30');
      expect(await outcomes()).toEqual(['goal_near:retry']);
      at('2026-10-27', '21:59');
      expect(await outcomes()).toEqual(['goal_near:retry']);
      expect(await logEntry('goal_near', goal.id)).toMatchObject({ status: 'not_sent', attempts: 2, sendUntil: '2026-10-28' });

      await restart();
      refuse(null);
      at('2026-10-28', '09:59');
      expect(await tick()).toEqual([]);
      at('2026-10-28', '10:00');
      expect(await outcomes()).toEqual(['goal_near:sent']);
      expect(sent()).toHaveLength(1);
      expect(sent()[0].text).toContain('Цель «Такси»');
      expect(await logEntry('goal_near', goal.id)).toMatchObject({ status: 'sent', attempts: 3 });
    });

    it('a goal still not out when the next day ends: kept failed with the reason, never sent', async () => {
      await auditedOnOctober14();
      const goal = (await goalNamed('Такси'))!;
      await record('2026-10-27', 'Транспорт', 60_000, 'Такси');
      refuse(networkError('ENOTFOUND'));
      at('2026-10-27', '12:30');
      expect(await outcomes()).toEqual(['goal_near:retry']);
      at('2026-10-28', '12:30');
      expect(await outcomes()).toEqual(['goal_near:retry']);

      refuse(null);
      at('2026-10-29', '12:30');
      expect(await tick()).toEqual([]);
      expect(sent()).toEqual([]);
      expect(await logEntry('goal_near', goal.id)).toMatchObject({
        status: 'failed', attempts: 2, error: expect.stringMatching(/^не ушло: нет сети, 2 попытки, последняя ошибка .*ENOTFOUND/),
      });
    });

    it('a goal over its limit while the 80% message waits: the excess goes, the 80% one is kept skipped', async () => {
      await auditedOnOctober14();
      const goal = (await goalNamed('Такси'))!;
      await record('2026-10-27', 'Транспорт', 60_000, 'Такси');
      refuse(networkError('ENOTFOUND'));
      at('2026-10-27', '12:30');
      expect(await outcomes()).toEqual(['goal_near:retry']);

      refuse(null);
      await record('2026-10-28', 'Транспорт', 30_000, 'Такси');
      at('2026-10-28', '12:30');
      expect(await outcomes()).toEqual(['goal_over:sent']);
      expect(sent()).toHaveLength(1);
      expect(await logEntry('goal_near', goal.id)).toMatchObject({ status: 'skipped' });
    });

    it('a subscription reminder not out on its day: kept failed with the reason the next day, not sent then', async () => {
      await auditedOnOctober14();
      await remindAboutKinopoisk();
      const goal = (await goalNamed('Кинопоиск'))!;
      refuse(networkError('ENOTFOUND'));
      const subscriptions = async () => (await tick()).filter(result => result.kind === 'subscription').map(result => result.outcome);

      at('2026-11-02', '10:00');
      expect(await subscriptions()).toEqual(['retry']);
      await restart();
      at('2026-11-02', '23:59');
      expect(await subscriptions()).toEqual(['retry']);

      refuse(null);
      at('2026-11-03', '10:00');
      expect(await subscriptions()).toEqual([]);
      expect(sent().filter(message => message.text.includes('Кинопоиск'))).toEqual([]);
      expect(await logEntry('subscription', `${goal.id}:2026-11-02`)).toMatchObject({
        status: 'failed', attempts: 2, error: expect.stringMatching(/^не ушло: нет сети, 2 попытки, последняя ошибка /),
      });
    });

    it('the audit call not out on the 1st: kept failed with the reason on the 2nd, not sent then', async () => {
      await auditedOnOctober14();
      refuse(networkError('EAI_AGAIN'));
      const audits = async () => (await tick()).filter(result => result.kind.startsWith('audit')).map(result => result.outcome);

      at('2026-11-01', '10:00');
      expect(await audits()).toEqual(['retry']);
      at('2026-11-01', '23:59');
      expect(await audits()).toEqual(['retry']);

      refuse(null);
      at('2026-11-02', '10:00');
      expect(await audits()).toEqual([]);
      expect(sent().filter(message => message.text.startsWith('<b>Ревизия'))).toEqual([]);
      expect(await logEntry('audit', '2026-10')).toMatchObject({
        status: 'failed', attempts: 2, error: expect.stringMatching(/^не ушло: нет сети, 2 попытки, последняя ошибка .*EAI_AGAIN/),
      });
    });

    it('a reminder claimed but never finished (the process stopped mid-send) is not tried again', async () => {
      await auditedOnOctober14();
      const goal = (await goalNamed('Такси'))!;
      await record('2026-10-27', 'Транспорт', 60_000, 'Такси');
      await new SqliteNotificationLogRepository(running.ds).claim({ id: 'crashed', userId: owner, kind: 'goal_near', period: goal.id, sendUntil: '2026-10-28' });
      await restart();

      at('2026-10-27', '12:30');
      expect(await tick()).toEqual([]);
      at('2026-10-28', '12:30');
      expect(await tick()).toEqual([]);
      expect(sent()).toEqual([]);
      expect(await logEntry('goal_near', goal.id)).toMatchObject({ status: 'sending' });
    });
  });

  describe('a reminder whose day the bot was not running (FT-173)', () => {
    const missed = { status: 'failed', attempts: 0, error: 'не ушло: ни одной попытки' };

    it('a subscription with «Напомнить»: its day keeps a failed row the next day; nothing is sent then or later', async () => {
      await auditedOnOctober14();
      await remindAboutKinopoisk();
      const goal = (await goalNamed('Кинопоиск'))!;
      // The bot ran in the morning of the reminder day, before 10:00, and then not at all
      at('2026-11-02', '09:30');
      await tick();

      at('2026-11-03', '10:00');
      expect((await tick()).filter(result => result.kind === 'subscription')).toEqual([]);
      expect(await logEntry('subscription', `${goal.id}:2026-11-02`)).toMatchObject(missed);

      await restart();
      at('2026-11-03', '18:00');
      expect((await tick()).filter(result => result.kind === 'subscription')).toEqual([]);
      expect(sent().filter(message => message.text.includes('Кинопоиск'))).toEqual([]);
      expect(await logEntry('subscription', `${goal.id}:2026-11-02`)).toMatchObject(missed);
    });

    it('the audit call of the 1st, with spendings to mark: a failed row on the 2nd; nothing is sent', async () => {
      await auditedOnOctober14();
      at('2026-11-02', '10:00');
      expect((await tick()).filter(result => result.kind.startsWith('audit'))).toEqual([]);
      expect(await logEntry('audit', '2026-10')).toMatchObject(missed);

      at('2026-11-02', '20:00');
      expect((await tick()).filter(result => result.kind.startsWith('audit'))).toEqual([]);
      expect(sent().filter(message => message.text.startsWith('<b>Ревизия'))).toEqual([]);
    });

    it('nothing to call to on the 1st, or the setting off: no row', async () => {
      await auditedOnOctober14();
      await remindAboutKinopoisk();
      const goal = (await goalNamed('Кинопоиск'))!;
      await save({ goalAlertsEnabled: false, auditEnabled: false });
      at('2026-11-02', '10:00');
      await tick();
      expect(await logEntry('audit', '2026-10')).toBeNull();
      at('2026-11-03', '10:00');
      await tick();
      expect(await logEntry('subscription', `${goal.id}:2026-11-02`)).toBeNull();

      await save({ auditEnabled: true });
      const opened = await audit('2026-12-01');
      for (const candidate of opened.candidates) {
        await running.auditModule.getDecideAuditCandidateUseCase().execute({
          userId: owner, auditId: opened.id!, candidateId: candidate.id, body: { decision: 'need' }, today: '2026-12-01',
        });
      }
      unwrap(await running.auditModule.getFinishAuditUseCase().execute({ userId: owner, auditId: opened.id!, today: '2026-12-01' }));
      at('2026-12-02', '10:00');
      await tick();
      expect(await logEntry('audit', '2026-11')).toBeNull();
    });

    it('yesterday that cannot be read leaves no trace, and today\'s reminders still go out', async () => {
      await auditedOnOctober14();
      await record('2026-10-27', 'Транспорт', 60_000, 'Такси');
      const goals = running.auditModule.getListGoalRemindersUseCase.bind(running.auditModule);
      jest.spyOn(running.auditModule, 'getListGoalRemindersUseCase').mockImplementation(() => {
        const useCase = goals();
        return { execute: (input: { userId: string; today?: string }) => (input.today === '2026-10-26'
          ? Promise.reject(new Error('SQLITE_BUSY: database is locked'))
          : useCase.execute(input)) } as never;
      });

      at('2026-10-27', '12:30');
      expect(await outcomes()).toEqual(['goal_near:sent']);
    });

    it('a reminder that went out on its day is left as it was', async () => {
      await auditedOnOctober14();
      await remindAboutKinopoisk();
      const goal = (await goalNamed('Кинопоиск'))!;
      at('2026-11-01', '10:00');
      await tick();
      at('2026-11-02', '10:00');
      await tick();

      at('2026-11-03', '10:00');
      await tick();
      expect(await logEntry('subscription', `${goal.id}:2026-11-02`)).toMatchObject({ status: 'sent', attempts: 1 });
      expect(await logEntry('audit', '2026-10')).toMatchObject({ status: 'sent', attempts: 1 });
    });
  });

  it('two bot processes over the same file at the same minute: one message', async () => {
    await auditedOnOctober14();
    await record('2026-10-27', 'Транспорт', 60_000, 'Такси');
    const second = await start();
    at('2026-10-27', '12:30');

    await Promise.all([tick(), second.notificationModule.getReminders()!.tick(reminderSender(stand.telegram))]);

    expect(sent()).toHaveLength(1);
  });
});
