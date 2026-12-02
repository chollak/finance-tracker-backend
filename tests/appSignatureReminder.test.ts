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
import { SqliteAppSignatureRepository } from '../src/modules/user/infrastructure/persistence/SqliteAppSignatureRepository';
import { NotificationModule } from '../src/modules/notification/notificationModule';
import { SqliteNotificationLogRepository } from '../src/modules/notification/infrastructure/SqliteNotificationLogRepository';
import {
  APP_SIGNATURE_REMINDER_RULES,
  appSignatureReminderDay,
} from '../src/modules/notification/domain/appSignatureReminder';
import { appSignatureSender } from '../src/delivery/messaging/telegram/handlers/appSignatureHandlers';
import { telegramAccess } from '../src/shared/domain/access/telegramAccess';
import { DatabaseFile, prepareDatabaseOnce } from './helpers/testDatabase';
import { SentMessage, TelegramStand } from './helpers/telegramStand';

const OWNER_ID = '597843119';
const OTHER_ID = '900000143';
/** 15:15 in Tashkent on 9 December. */
const EXPIRES = '2026-12-09T10:15:00.000Z';
const REMINDER = '<b>Подпись Kapelka на iPhone истекает завтра в 15:15</b>\n'
  + 'Переподпишите сборку: подключите iPhone к маку и нажмите Run в Xcode.';

/** #450: the day before the iOS build's signature ends, the bot tells the owner of the Shortcut token. */
describe('app signature reminder rule (#450)', () => {
  it('the day before the end on the owner’s clock, from 10:00', () => {
    expect(APP_SIGNATURE_REMINDER_RULES.from).toBe('10:00');
    expect(appSignatureReminderDay(new Date(EXPIRES), 'Asia/Tashkent')).toBe('2026-12-08');
    // 01:00 on 10 December in Tashkent: the day before is the 9th, not the 8th of UTC
    expect(appSignatureReminderDay(new Date('2026-12-09T20:00:00Z'), 'Asia/Tashkent')).toBe('2026-12-09');
  });
});

describe('app signature reminder in the bot (#450)', () => {
  let db: DatabaseFile;
  let clock: Date;
  let stand: TelegramStand;

  interface Running {
    ds: DataSource;
    userModule: UserModule;
    notificationModule: NotificationModule;
  }
  let running: Running;
  const migrated = prepareDatabaseOnce();
  const sent = (): SentMessage[] => stand.sent();

  async function start(shortcutOwner: string | null = OWNER_ID): Promise<Running> {
    const ds = await db.open();
    const categoryModule = new CategoryModule(new SqliteCategoryRepository(ds));
    const accountModule = new AccountModule(new SqliteAccountRepository(ds), undefined, new SqliteAccountMoveRepository(ds));
    const transactionModule = new TransactionModule(new SqliteTransactionRepository(ds));
    transactionModule.setCategoryResolver(categoryModule.getCatalog());
    transactionModule.setAccountResolver(accountModule.getBook());
    const userModule = new UserModule(new SqliteUserRepository(ds), new SqliteUserSettingsRepository(ds), new SqliteAppSignatureRepository(ds));
    const notificationModule = new NotificationModule(
      new SqliteNotificationLogRepository(ds),
      { transactionModule, userModule, access: telegramAccess([OWNER_ID, OTHER_ID]), shortcutOwner },
      () => clock
    );
    stand.start({ transactionModule, userModule, notificationModule, categoryModule, accountModule });
    return { ds, userModule, notificationModule };
  }

  /** The bot's process starting again over the same file: a new scheduler, what it settled in memory is gone. */
  async function restart(shortcutOwner: string | null = OWNER_ID): Promise<void> {
    await running.ds.destroy();
    running = await start(shortcutOwner);
  }

  /** The iOS app's request with the token carried this date (`X-App-Signature-Expires`). */
  async function appSent(expiresAt: string, telegramId: string = OWNER_ID): Promise<string> {
    await running.userModule.rememberAppSignature(telegramId, new Date(expiresAt));
    return (await running.userModule.getGetOrCreateUserUseCase().execute({ telegramId })).id;
  }

  /** The clock reads this time in Tashkent (UTC+5). */
  function at(date: string, time: string): void {
    clock = new Date(`${date}T${time}:00+05:00`);
  }

  async function tick() {
    return running.notificationModule.getAppSignature()!.tick(appSignatureSender(stand.telegram));
  }

  function logEntry(owner: string, period: string) {
    return new SqliteNotificationLogRepository(running.ds).find(owner, 'app_signature', period);
  }

  /** A request that never left the machine: no DNS after sleep (FT-144). */
  const noNetwork = () => Object.assign(new Error('getaddrinfo ENOTFOUND api.telegram.org'), { code: 'ENOTFOUND' });

  beforeEach(async () => {
    db = migrated.newFile();
    stand = new TelegramStand({ id: Number(OWNER_ID), first_name: 'Shukur' });
    stand.install();
    jest.spyOn(AppConfig, 'getWebAppUrl').mockReturnValue('https://miniapp.test');
    at('2026-12-02', '12:00');
    running = await start();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await db.remove();
  });

  it('the day before, from 10:00, once — a second tick, a restart of the scheduler and the next day say nothing', async () => {
    const owner = await appSent(EXPIRES);

    at('2026-12-07', '12:00');
    expect(await tick()).toEqual([]);
    at('2026-12-08', '09:59');
    expect(await tick()).toEqual([]);

    at('2026-12-08', '10:00');
    expect(await tick()).toEqual([{ userId: owner, period: EXPIRES, outcome: 'sent' }]);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].chatId).toBe(OWNER_ID);
    expect(sent()[0].text).toBe(REMINDER);
    expect(sent()[0].keyboard).toEqual([]);
    expect(await logEntry(owner, EXPIRES)).toMatchObject({ status: 'sent', chatId: OWNER_ID });

    at('2026-12-08', '10:01');
    expect(await tick()).toEqual([]);
    await restart();
    expect(await tick()).toEqual([]);
    // The app sends the same date with every request: still nothing
    await appSent(EXPIRES);
    at('2026-12-08', '22:00');
    expect(await tick()).toEqual([]);
    at('2026-12-09', '10:00');
    expect(await tick()).toEqual([]);
    expect(sent()).toHaveLength(1);
  });

  it('a new build is a new date, reminded again a week later', async () => {
    const owner = await appSent(EXPIRES);
    at('2026-12-08', '10:00');
    await tick();

    at('2026-12-09', '12:00');
    const next = '2026-12-16T09:00:00.000Z';
    await appSent(next);
    expect(await tick()).toEqual([]);
    at('2026-12-15', '11:00');
    expect(await tick()).toEqual([{ userId: owner, period: next, outcome: 'sent' }]);
    expect(sent().map(message => message.text)).toEqual([
      REMINDER,
      REMINDER.replace('15:15', '14:00'),
    ]);
  });

  it('nothing without a date, nor for someone who is not the token’s owner', async () => {
    at('2026-12-08', '10:00');
    expect(await tick()).toEqual([]);

    await appSent(EXPIRES, OTHER_ID);
    expect(await tick()).toEqual([]);
    expect(sent()).toEqual([]);
  });

  it('without the token and its owner the reminder is off', async () => {
    await restart(null);
    expect(running.notificationModule.getAppSignature()).toBeUndefined();
  });

  it('a reminder that never left is tried again next minute while its day lasts, then kept failed', async () => {
    const owner = await appSent(EXPIRES);

    stand.refuse('sendMessage', noNetwork(), { times: Infinity });
    at('2026-12-08', '10:00');
    expect(await tick()).toEqual([{ userId: owner, period: EXPIRES, outcome: 'retry' }]);
    at('2026-12-08', '23:59');
    expect(await tick()).toEqual([{ userId: owner, period: EXPIRES, outcome: 'retry' }]);
    expect(await logEntry(owner, EXPIRES)).toMatchObject({ status: 'not_sent', attempts: 2, sendUntil: '2026-12-08' });

    // It says «завтра»: not sent on the day itself
    stand.stopRefusing('sendMessage');
    at('2026-12-09', '08:00');
    expect(await tick()).toEqual([]);
    expect(await logEntry(owner, EXPIRES)).toMatchObject({
      status: 'failed',
      error: 'не ушло: нет сети, 2 попытки, последняя ошибка getaddrinfo ENOTFOUND api.telegram.org',
    });
    expect(sent()).toEqual([]);
  });

  it('a reminder that left on the second attempt is sent once', async () => {
    const owner = await appSent(EXPIRES);
    stand.refuse('sendMessage', noNetwork(), { times: 1 });
    at('2026-12-08', '10:00');
    expect(await tick()).toEqual([{ userId: owner, period: EXPIRES, outcome: 'retry' }]);
    at('2026-12-08', '10:01');
    expect(await tick()).toEqual([{ userId: owner, period: EXPIRES, outcome: 'sent' }]);
    expect(await logEntry(owner, EXPIRES)).toMatchObject({ status: 'sent', attempts: 2 });
    expect(sent().map(message => message.text)).toEqual([REMINDER]);
  });

  it('the bot was not running on the reminder day: a failed row the next day, nothing sent late', async () => {
    const owner = await appSent(EXPIRES);

    at('2026-12-09', '09:00');
    expect(await tick()).toEqual([]);
    expect(await logEntry(owner, EXPIRES)).toMatchObject({ status: 'failed', attempts: 0, error: 'не ушло: ни одной попытки' });
    await restart();
    at('2026-12-09', '10:00');
    expect(await tick()).toEqual([]);
    expect(sent()).toEqual([]);
  });

  it('Telegram refused it: kept failed, not sent twice', async () => {
    const owner = await appSent(EXPIRES);

    stand.block();
    at('2026-12-08', '10:00');
    expect(await tick()).toEqual([{ userId: owner, period: EXPIRES, outcome: 'failed' }]);
    stand.unblock();
    at('2026-12-08', '10:01');
    expect(await tick()).toEqual([]);
    await restart();
    expect(await tick()).toEqual([]);
    expect(sent()).toEqual([]);
  });

  it('two processes over the same file: one reminder', async () => {
    await appSent(EXPIRES);
    const second = new NotificationModule(
      new SqliteNotificationLogRepository(running.ds),
      { transactionModule: new TransactionModule(new SqliteTransactionRepository(running.ds)), userModule: running.userModule, access: telegramAccess([OWNER_ID]), shortcutOwner: OWNER_ID },
      () => clock
    );

    at('2026-12-08', '10:00');
    const sender = appSignatureSender(stand.telegram);
    await Promise.all([tick(), second.getAppSignature()!.tick(sender)]);
    expect(sent()).toHaveLength(1);
  });
});
