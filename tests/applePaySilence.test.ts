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
import { NotificationModule } from '../src/modules/notification/notificationModule';
import { SqliteNotificationLogRepository } from '../src/modules/notification/infrastructure/SqliteNotificationLogRepository';
import {
  APPLE_PAY_SILENCE_RULES,
  applePaySilenceOwner,
  applePaySilenceSince,
  applePaySilenceWindow,
} from '../src/modules/notification/domain/applePaySilence';
import { applePaySilenceSender } from '../src/delivery/messaging/telegram/handlers/applePaySilenceHandlers';
import { addDaysToDateOnly } from '../src/shared/domain/dates/dateOnly';
import { shortcutCaptureAccess } from '../src/shared/domain/access/shortcutCaptureAccess';
import { telegramAccess } from '../src/shared/domain/access/telegramAccess';
import { DatabaseFile, prepareDatabaseOnce } from './helpers/testDatabase';
import { SentMessage, TelegramStand } from './helpers/telegramStand';

const OWNER_ID = '597843119';
const OTHER_ID = '900000143';
const NOTE = '<b>Два дня нет оплат Apple Pay</b>\nЕсли платили картой — проверьте автоматизацию и подпись Kapelka на iPhone.';

/** Every day from `from` to `to`, both included. */
function daysFrom(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDaysToDateOnly(day, 1)) days.push(day);
  return days;
}

/**
 * #451: «Два дня нет оплат Apple Pay» — the rule. Two full days with no Apple Pay payment (and none today so far),
 * after 14 days with payments on most of them; the last payment day names the silence.
 */
describe('Apple Pay silence rule (#451)', () => {
  const today = '2026-11-17';

  it('the thresholds: 2 silent days after 8 of 14 days with payments; the window is the 16 days before today and today', () => {
    expect(APPLE_PAY_SILENCE_RULES).toEqual({ silentDays: 2, historyDays: 14, activeDaysAtLeast: 8 });
    expect(applePaySilenceWindow(today)).toEqual({ from: '2026-11-01', to: today });
  });

  it('ordinary days — a payment yesterday, the day before or today — are no silence', () => {
    const history = daysFrom('2026-11-01', '2026-11-14');
    expect(applePaySilenceSince([...history, '2026-11-16'], today)).toBeNull();
    expect(applePaySilenceSince([...history, '2026-11-15'], today)).toBeNull();
    expect(applePaySilenceSince([...history, today], today)).toBeNull();
  });

  it('two full days with none after payments on most days: the silence, named by the last payment day', () => {
    expect(applePaySilenceSince(daysFrom('2026-11-01', '2026-11-14'), today)).toBe('2026-11-14');
    // 8 of 14 is most of them, the order of the days does not matter
    const eight = ['2026-11-14', '2026-11-01', '2026-11-03', '2026-11-05', '2026-11-07', '2026-11-09', '2026-11-11', '2026-11-12'];
    expect(applePaySilenceSince(eight, today)).toBe('2026-11-14');
    // A day counts once, however many payments it has
    expect(applePaySilenceSince([...eight, '2026-11-14', '2026-11-14'], today)).toBe('2026-11-14');
  });

  it('no habit, no silence: an empty history, 7 of 14 days, one silent day only', () => {
    expect(applePaySilenceSince([], today)).toBeNull();
    const seven = ['2026-11-01', '2026-11-03', '2026-11-05', '2026-11-07', '2026-11-09', '2026-11-11', '2026-11-13'];
    expect(applePaySilenceSince(seven, today)).toBeNull();
    // Payments before the window do not count
    expect(applePaySilenceSince([...seven, '2026-10-31'], today)).toBeNull();
    // Only yesterday was silent: not two days yet
    expect(applePaySilenceSince(daysFrom('2026-11-02', '2026-11-15'), today)).toBeNull();
  });

  it('only the owner of a Shortcut token set with its owner: without the token the rule is off', () => {
    const access = telegramAccess([OWNER_ID]);
    const setting = (token?: string, owner?: string, production = false) =>
      applePaySilenceOwner(shortcutCaptureAccess({ token, owner }, { production, access }));
    expect(setting('a'.repeat(32), OWNER_ID, true)).toBe(OWNER_ID);
    expect(setting('dev-token', `0${OWNER_ID}`)).toBe(OWNER_ID);
    expect(setting(undefined, undefined)).toBeNull();
    expect(setting(undefined, OWNER_ID)).toBeNull();
    // Outside production a token may work with no owner: nobody to tell
    expect(setting('dev-token', undefined)).toBeNull();
    // An owner who is not allowed in: the Shortcut is off
    expect(setting('dev-token', OTHER_ID)).toBeNull();
  });
});

/**
 * #451 end to end on a real SQLite file: the note goes to the owner of the Shortcut token at the daily summary's time
 * on the owner's clock, once a silence; again only after payments came back and stopped again. Drawn by the bot's own
 * sender into the stand's chats.
 */
describe('Apple Pay silence note in the bot (#451)', () => {
  let db: DatabaseFile;
  let clock: Date;
  let stand: TelegramStand;
  let forgotten = 0;
  const sent = (): SentMessage[] => stand.sent().slice(forgotten);
  const forgetSent = () => {
    forgotten = stand.sent().length;
  };

  interface Running {
    ds: DataSource;
    transactionModule: TransactionModule;
    userModule: UserModule;
    notificationModule: NotificationModule;
  }
  let running: Running;
  const migrated = prepareDatabaseOnce();

  /** The modules the app builds over one connection: a process of its own when `ds` is another `open()` (#466). */
  function modulesOn(ds: DataSource, shortcutOwner: string | null) {
    const categoryModule = new CategoryModule(new SqliteCategoryRepository(ds));
    const accountModule = new AccountModule(new SqliteAccountRepository(ds), undefined, new SqliteAccountMoveRepository(ds));
    const transactionModule = new TransactionModule(new SqliteTransactionRepository(ds));
    transactionModule.setCategoryResolver(categoryModule.getCatalog());
    transactionModule.setAccountResolver(accountModule.getBook());
    const userModule = new UserModule(new SqliteUserRepository(ds), new SqliteUserSettingsRepository(ds));
    const notificationModule = new NotificationModule(
      new SqliteNotificationLogRepository(ds),
      { transactionModule, userModule, access: telegramAccess([OWNER_ID, OTHER_ID]), shortcutOwner },
      () => clock
    );
    return { categoryModule, accountModule, transactionModule, userModule, notificationModule };
  }

  async function start(shortcutOwner: string | null = OWNER_ID): Promise<Running> {
    const ds = await db.open();
    const { categoryModule, accountModule, transactionModule, userModule, notificationModule } = modulesOn(ds, shortcutOwner);
    stand.start({ transactionModule, userModule, notificationModule, categoryModule, accountModule });
    return { ds, transactionModule, userModule, notificationModule };
  }

  async function restart(shortcutOwner: string | null = OWNER_ID): Promise<void> {
    await running.ds.destroy();
    running = await start(shortcutOwner);
  }

  async function user(telegramId: string = OWNER_ID): Promise<string> {
    stand.chatWith(Number(telegramId));
    const created = await running.userModule.getGetOrCreateUserUseCase().execute({ telegramId, firstName: 'Shukur' });
    return created.id;
  }

  /** A card payment the iOS app sent (FT-176) — or, with `origin`, a record written another way. */
  async function payment(owner: string, date: string, origin: 'apple_pay' | 'telegram' = 'apple_pay') {
    const created = await running.transactionModule.getCreateTransactionUseCase().execute({
      userId: owner, amountMinor: 2_500_000, category: 'Кафе', type: 'expense', description: 'Кафе', date, source: origin,
    } as any);
    if (!created.success) throw created.error;
  }

  async function payEveryDay(owner: string, from: string, to: string, origin: 'apple_pay' | 'telegram' = 'apple_pay') {
    for (const day of daysFrom(from, to)) await payment(owner, day, origin);
  }

  /** The clock reads this time in Tashkent (UTC+5). */
  function at(date: string, time: string): void {
    clock = new Date(`${date}T${time}:00+05:00`);
  }

  async function tick() {
    return running.notificationModule.getApplePaySilence()!.tick(applePaySilenceSender(stand.telegram));
  }

  function logEntry(owner: string, period: string) {
    return new SqliteNotificationLogRepository(running.ds).find(owner, 'apple_pay_silence', period);
  }

  /** A request that never left the machine: no DNS after sleep (FT-144). */
  const noNetwork = () => Object.assign(new Error('getaddrinfo ENOTFOUND api.telegram.org'), { code: 'ENOTFOUND' });

  beforeEach(async () => {
    db = migrated.newFile();
    forgotten = 0;
    stand = new TelegramStand({ id: Number(OWNER_ID), first_name: 'Shukur' });
    stand.install();
    jest.spyOn(AppConfig, 'getWebAppUrl').mockReturnValue('https://miniapp.test');
    running = await start();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await db.remove();
  });

  it('ordinary days: payments every day — nothing is said', async () => {
    const owner = await user();
    await payEveryDay(owner, '2026-11-01', '2026-11-16');

    at('2026-11-17', '21:00');
    expect(await tick()).toEqual([]);
    expect(sent()).toEqual([]);
    expect(await logEntry(owner, '2026-11-16')).toBeNull();
  });

  it('two days of silence: at the daily summary\'s time on the owner\'s clock, once — a second tick, a restart, the next day say nothing', async () => {
    const owner = await user();
    await payEveryDay(owner, '2026-11-01', '2026-11-14');

    at('2026-11-17', '20:59');
    expect(await tick()).toEqual([]);

    at('2026-11-17', '21:00');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'sent' }]);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].chatId).toBe(OWNER_ID);
    expect(sent()[0].text).toBe(NOTE);
    expect(sent()[0].keyboard).toEqual([]);
    expect(await logEntry(owner, '2026-11-14')).toMatchObject({ status: 'sent', chatId: OWNER_ID });

    at('2026-11-17', '21:01');
    expect(await tick()).toEqual([]);
    await restart();
    expect(await tick()).toEqual([]);
    at('2026-11-18', '21:00');
    expect(await tick()).toEqual([]);
    expect(sent()).toHaveLength(1);
  });

  it('the daily summary\'s own time: changed in the settings, the note follows it, even with the summary off', async () => {
    const owner = await user();
    await payEveryDay(owner, '2026-11-01', '2026-11-14');
    const changed = await running.userModule.getUpdateUserSettingsUseCase().execute({
      userId: owner, patch: { dailySummaryTime: '20:00', dailySummaryEnabled: false },
    } as any);
    if (!changed.success) throw changed.error;

    at('2026-11-17', '19:59');
    expect(await tick()).toEqual([]);
    at('2026-11-17', '20:00');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'sent' }]);
  });

  it('an empty history, or records written another way: nothing is said', async () => {
    const owner = await user();
    at('2026-11-17', '21:00');
    expect(await tick()).toEqual([]);

    await payEveryDay(owner, '2026-11-01', '2026-11-14', 'telegram');
    // A new process: the day is read again, not taken as handled by the tick above
    await restart();
    expect(await tick()).toEqual([]);
    expect(sent()).toEqual([]);
  });

  it('payments came back and stopped again: a new silence, told again', async () => {
    const owner = await user();
    await payEveryDay(owner, '2026-11-01', '2026-11-14');
    at('2026-11-17', '21:00');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'sent' }]);
    forgetSent();

    // A payment today ends the silence: nothing more about it
    await payEveryDay(owner, '2026-11-18', '2026-11-30');
    at('2026-11-18', '21:00');
    expect(await tick()).toEqual([]);

    at('2026-12-03', '21:00');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-30', outcome: 'sent' }]);
    expect(sent().map(message => message.text)).toEqual([NOTE]);
  });

  it('only the owner of the Shortcut token: another user with the same silence gets nothing', async () => {
    const owner = await user();
    const other = await user(OTHER_ID);
    await payEveryDay(other, '2026-11-01', '2026-11-14');
    await payEveryDay(owner, '2026-11-01', '2026-11-16');

    at('2026-11-17', '21:00');
    expect(await tick()).toEqual([]);
    expect(sent()).toEqual([]);
  });

  it('without the token and its owner the rule is off', async () => {
    await restart(null);
    expect(running.notificationModule.getApplePaySilence()).toBeUndefined();
  });

  it('a note that never left is tried again next minute, and the day after while the silence lasts', async () => {
    const owner = await user();
    await payEveryDay(owner, '2026-11-01', '2026-11-14');

    stand.refuse('sendMessage', noNetwork(), { times: Infinity });
    at('2026-11-17', '21:00');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'retry' }]);
    at('2026-11-17', '23:59');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'retry' }]);
    expect(await logEntry(owner, '2026-11-14')).toMatchObject({ status: 'not_sent', attempts: 2, sendUntil: '2026-11-18' });

    stand.stopRefusing('sendMessage');
    at('2026-11-18', '21:00');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'sent' }]);
    expect(sent().map(message => message.text)).toEqual([NOTE]);
    expect(await logEntry(owner, '2026-11-14')).toMatchObject({ status: 'sent', attempts: 3 });
  });

  it('a note that never left yesterday is tried again from 08:00, as «Итоги за вчера», not from the summary\'s time (#458)', async () => {
    const owner = await user();
    await payEveryDay(owner, '2026-11-01', '2026-11-14');

    stand.refuse('sendMessage', noNetwork(), { times: Infinity });
    at('2026-11-17', '21:00');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'retry' }]);

    // Not at night: nobody is woken
    at('2026-11-18', '07:59');
    expect(await tick()).toEqual([]);
    at('2026-11-18', '08:00');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'retry' }]);

    stand.stopRefusing('sendMessage');
    at('2026-11-18', '08:01');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'sent' }]);
    expect(sent().map(message => message.text)).toEqual([NOTE]);
    expect(await logEntry(owner, '2026-11-14')).toMatchObject({ status: 'sent', attempts: 3 });

    at('2026-11-18', '08:02');
    expect(await tick()).toEqual([]);
    at('2026-11-18', '21:00');
    expect(await tick()).toEqual([]);
    expect(sent()).toHaveLength(1);
  });

  it('the morning only takes back a note that did not leave: a new silence still waits for the summary\'s time (#458)', async () => {
    const owner = await user();
    await payEveryDay(owner, '2026-11-01', '2026-11-14');

    at('2026-11-17', '08:00');
    expect(await tick()).toEqual([]);
    expect(await logEntry(owner, '2026-11-14')).toBeNull();
    at('2026-11-17', '21:00');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'sent' }]);
  });

  it('a note that did not leave before its last day is kept failed with the reason', async () => {
    const owner = await user();
    await payEveryDay(owner, '2026-11-01', '2026-11-14');

    stand.refuse('sendMessage', noNetwork(), { times: Infinity });
    at('2026-11-17', '21:00');
    await tick();
    at('2026-11-18', '21:00');
    await tick();
    at('2026-11-19', '08:00');
    expect(await tick()).toEqual([]);
    expect(await logEntry(owner, '2026-11-14')).toMatchObject({
      status: 'failed',
      error: 'не ушло: нет сети, 2 попытки, последняя ошибка getaddrinfo ENOTFOUND api.telegram.org',
    });
    at('2026-11-19', '21:00');
    expect(await tick()).toEqual([]);
  });

  it('Telegram refused it: kept failed, not sent twice', async () => {
    const owner = await user();
    await payEveryDay(owner, '2026-11-01', '2026-11-14');

    stand.block();
    at('2026-11-17', '21:00');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'failed' }]);
    stand.unblock();
    at('2026-11-17', '21:01');
    expect(await tick()).toEqual([]);
    await restart();
    expect(await tick()).toEqual([]);
    expect(sent()).toEqual([]);
  });

  it('two processes over the same file: one note', async () => {
    const owner = await user();
    await payEveryDay(owner, '2026-11-01', '2026-11-14');
    const second = new NotificationModule(
      new SqliteNotificationLogRepository(running.ds),
      { transactionModule: running.transactionModule, userModule: running.userModule, access: telegramAccess([OWNER_ID]), shortcutOwner: OWNER_ID },
      () => clock
    );

    at('2026-11-17', '21:00');
    const sender = applePaySilenceSender(stand.telegram);
    await Promise.all([tick(), second.getApplePaySilence()!.tick(sender)]);
    expect(sent()).toHaveLength(1);
  });

  it('a restart between the morning and the evening: the note the morning took back goes once, the evening says nothing (#466)', async () => {
    const owner = await user();
    await payEveryDay(owner, '2026-11-01', '2026-11-14');

    stand.refuse('sendMessage', noNetwork(), { times: Infinity });
    at('2026-11-17', '21:00');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'retry' }]);
    at('2026-11-18', '08:00');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'retry' }]);

    // A restart in the morning: what the process kept in memory is gone, the row `not_sent` stays in the file
    await restart();
    stand.stopRefusing('sendMessage');
    at('2026-11-18', '08:01');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'sent' }]);
    expect(await logEntry(owner, '2026-11-14')).toMatchObject({ status: 'sent', attempts: 3 });

    // Another restart before the evening: the rest of the morning, the summary's time and the next morning say nothing
    await restart();
    at('2026-11-18', '12:00');
    expect(await tick()).toEqual([]);
    at('2026-11-18', '21:00');
    expect(await tick()).toEqual([]);
    at('2026-11-19', '08:00');
    expect(await tick()).toEqual([]);
    expect(sent().map(message => message.text)).toEqual([NOTE]);
  });

  it('two processes over the same file in the morning and the evening: the note that did not leave goes once (#466)', async () => {
    const owner = await user();
    await payEveryDay(owner, '2026-11-01', '2026-11-14');

    stand.refuse('sendMessage', noNetwork(), { times: Infinity });
    at('2026-11-17', '21:00');
    expect(await tick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'retry' }]);
    stand.stopRefusing('sendMessage');

    // The second process starts over the same file (its own connection) and ticks at the same minutes as the first
    const second = modulesOn(await db.open(), OWNER_ID).notificationModule.getApplePaySilence()!;
    const sender = applePaySilenceSender(stand.telegram);
    const bothTick = async () => (await Promise.all([tick(), second.tick(sender)])).flat();

    at('2026-11-18', '08:00');
    expect(await bothTick()).toEqual([{ userId: owner, period: '2026-11-14', outcome: 'sent' }]);
    expect(await logEntry(owner, '2026-11-14')).toMatchObject({ status: 'sent', attempts: 2 });

    at('2026-11-18', '08:01');
    expect(await bothTick()).toEqual([]);
    at('2026-11-18', '21:00');
    expect(await bothTick()).toEqual([]);
    expect(sent().map(message => message.text)).toEqual([NOTE]);
  });
});
