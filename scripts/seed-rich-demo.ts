/**
 * Demo data at a real person's scale (#948) for the local SQLite database: screens checked on a few dozen small
 * records broke on real ones (#946). Written through the app's own use cases, as `seed:test`.
 *
 * Creates, for the user with telegramId 900000002 (`X-Dev-User-Id: 900000002` opens it):
 * - seven accounts opened 122 days ago — two of them hidden, one in dollars — first launch done;
 * - several hundred records over 122 days, a turnover of well over 100 million сум: daily metro, taxi, coffee,
 *   groceries and lunches, monthly salary, advance, rent and bills, returns of colleagues' shares (`reimbursement`),
 *   a debt given and one returned, a deposit, dollars both ways, long bank names, a day of 14 million spent, and the
 *   newest records waiting in «Проверить»;
 * - transfers from the salary card, an exchange of dollars and a balance set by hand.
 *
 * The same every run (a fixed seed), dates counted back from today. It mirrors the iOS demo
 * (`ios/Kapelka/App/DemoCopy.swift`) in kind, not record for record.
 *
 * Usage: npm run seed:rich [-- --db=path/to/database.sqlite]
 */

import 'reflect-metadata';
import path from 'path';
import { createAppDataSource, DATABASE_FILE } from '../src/shared/infrastructure/database/database.config';
import { runMigrationsWithBackup } from '../src/shared/infrastructure/database/migrationRunner';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';
import { SqliteUserSettingsRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserSettingsRepository';
import { SqliteTransactionRepository } from '../src/modules/transaction/infrastructure/persistence/SqliteTransactionRepository';
import { CreateTransactionUseCase } from '../src/modules/transaction/application/createTransaction';
import { CategoryCatalog } from '../src/modules/category/application/categoryCatalog';
import { SqliteCategoryRepository } from '../src/modules/category/infrastructure/SqliteCategoryRepository';
import { AccountModule } from '../src/modules/account/accountModule';
import { SqliteAccountRepository } from '../src/modules/account/infrastructure/SqliteAccountRepository';
import { SqliteAccountMoveRepository } from '../src/modules/account/infrastructure/SqliteAccountMoveRepository';
import { todayDateOnly } from '../src/shared/domain/dates/dateOnly';

const RICH_TELEGRAM_ID = '900000002';
const DAYS = 122;

/** SplitMix64: the same numbers on every run and every machine. */
class SplitMix {
  private state: bigint;
  constructor(seed: number) {
    this.state = BigInt(seed);
  }
  next(): bigint {
    const mask = (BigInt('1') << BigInt('64')) - BigInt('1');
    this.state = (this.state + BigInt('0x9E3779B97F4A7C15')) & mask;
    let z = this.state;
    z = ((z ^ (z >> BigInt('30'))) * BigInt('0xBF58476D1CE5E9B9')) & mask;
    z = ((z ^ (z >> BigInt('27'))) * BigInt('0x94D049BB133111EB')) & mask;
    return z ^ (z >> BigInt('31'));
  }
  int(low: number, high: number): number {
    return low + Number(this.next() % BigInt(high - low));
  }
  chance(probability: number): boolean {
    return Number(this.next() % BigInt('10000')) / 10000 < probability;
  }
  /** A sum between two, rounded to 100 сум above 10 000 as people pay. */
  sum(low: number, high: number): number {
    const value = this.int(low, high + 1);
    return value >= 10000 ? Math.floor(value / 100) * 100 : value;
  }
  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length)];
  }
}

const COFFEE = ['Coffee Box', 'BREW COFFEE TASHKENT CITY MALL', 'Starbucks Next', 'Кофейня у дома'];
const SHOPS = ['KORZINKA', 'OOO «KORZINKA.UZ» SUPERMARKET №47 MIRZO-ULUGBEK', 'Makro', 'HAVAS FOOD CITY', 'Carrefour Samarqand Darvoza'];
const LUNCH = ['Rayhon milliy taomlari', 'Evos', 'Столовая на работе', 'OQTEPA LAVASH CHILONZOR 9-KVARTAL'];
const HEALTH = ['Dori-Darmon', 'GRAND PHARM APTEKA №12', 'Akfa Medline'];
const STORES = ['Uzum Market', 'Texnomart', 'ZARA Tashkent City Mall', 'MEDIAPARK SAMARQAND DARVOZA'];

function daysAgo(days: number): Date {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date;
}

function databaseFile(): string {
  const arg = process.argv.find(value => value.startsWith('--db='));
  return arg ? path.resolve(arg.slice('--db='.length)) : DATABASE_FILE;
}

async function seed() {
  const file = databaseFile();
  console.log(`🌱 Seeding the rich demo into ${file}\n`);
  const dataSource = createAppDataSource(file);
  await dataSource.initialize();

  try {
    await runMigrationsWithBackup(dataSource, file, path.join(path.dirname(file), 'backups'));
    const users = new SqliteUserRepository(dataSource);
    if (await users.findByTelegramId(RICH_TELEGRAM_ID)) {
      console.log(`⚠️  User "${RICH_TELEGRAM_ID}" already exists. Delete it first to seed again.`);
      return;
    }
    const user = await users.getOrCreate({ telegramId: RICH_TELEGRAM_ID, userName: 'richdemo', firstName: 'Demo', lastName: 'Rich', languageCode: 'ru' });

    const accounts = new AccountModule(new SqliteAccountRepository(dataSource), undefined, new SqliteAccountMoveRepository(dataSource));
    const opened = todayDateOnly(daysAgo(DAYS));
    const account = async (name: string, kind: 'cash' | 'card', currency: 'UZS' | 'USD', openingBalanceMinor: number) => {
      const created = await accounts.getCreateAccountUseCase().execute({
        userId: user.id, body: { name, kind, currency, openingBalanceMinor, openingDate: opened },
      });
      if (!created.success) throw created.error;
      return created.data;
    };
    const [card] = await accounts.getBook().listForUser(user.id);
    await dataSource.query(
      `UPDATE accounts SET name = ?, opening_date = ?, opening_balance_minor = ? WHERE id = ?`,
      ['Карта TBC Visa', opened, 4_200_000_00, card.id]
    );
    const salary = await account('ЗП Davr Bank', 'card', 'UZS', 1_800_000_00);
    const saderat = await account('Saderat Uzcard', 'card', 'UZS', 950_000_00);
    const cash = await account('Наличные', 'cash', 'UZS', 1_500_000_00);
    const dollars = await account('Доллары', 'card', 'USD', 1_200_00);
    const deposit = await account('Вклад TBC', 'card', 'UZS', 20_000_000_00);
    const old = await account('Старая карта Uzum', 'card', 'UZS', 0);
    await dataSource.query(`UPDATE accounts SET is_hidden = 1 WHERE id IN (?, ?)`, [deposit.id, old.id]);
    await new SqliteUserSettingsRepository(dataSource).write(user.id, { onboardedAt: new Date(`${opened}T09:00:00+05:00`).toISOString() });

    const create = new CreateTransactionUseCase(
      new SqliteTransactionRepository(dataSource), new CategoryCatalog(new SqliteCategoryRepository(dataSource)), accounts.getBook()
    );
    let created = 0;
    let turnover = 0;
    type Write = {
      amount: number; category: string; note: string; date: string; merchant?: string; type?: 'income' | 'expense';
      semanticType?: string; accountId?: string; currency?: 'UZS' | 'USD'; needsReview?: boolean;
      source?: 'telegram' | 'miniapp' | 'manual' | 'apple_pay' | 'statement' | 'voice';
    };
    const write = async (record: Write) => {
      const dollarsRecord = record.currency === 'USD';
      const result = await create.execute({
        userId: user.id, type: record.type ?? 'expense', category: record.category, amount: record.amount,
        amountMinor: record.amount * 100, description: record.note, merchant: record.merchant, date: record.date,
        accountId: record.accountId ?? card.id, semanticType: record.semanticType, needsReview: record.needsReview,
        source: record.source ?? 'telegram', confidence: 0.9,
      } as Parameters<CreateTransactionUseCase['execute']>[0]);
      if (!result.success) throw result.error;
      created += 1;
      if (!dollarsRecord) turnover += record.amount;
    };
    const move = async (body: Record<string, unknown>) => {
      const result = await accounts.getCreateMoveUseCase().execute({ userId: user.id, body });
      if (!result.success) throw result.error;
    };

    const random = new SplitMix(948);
    for (let back = DAYS - 1; back >= 0; back -= 1) {
      const day = daysAgo(back);
      const date = todayDateOnly(day);
      const dayOfMonth = day.getDate();
      const weekday = day.getDay();

      for (let i = random.int(1, 4); i > 0; i -= 1) await write({ amount: 2500, category: 'Транспорт', note: 'Метро', date, source: 'apple_pay' });
      if (random.chance(0.45)) await write({ amount: random.sum(18000, 65000), category: 'Транспорт', note: 'Такси', merchant: 'YANDEX GO TAXI TASHKENT', date, source: 'apple_pay' });
      if (random.chance(0.55)) await write({ amount: random.sum(22000, 48000), category: 'Кафе', note: 'Кофе', merchant: random.pick(COFFEE), date, source: 'apple_pay' });
      if (random.chance(0.6)) await write({ amount: random.sum(45000, 450000), category: 'Продукты', note: 'Продукты', merchant: random.pick(SHOPS), date, accountId: random.chance(0.8) ? card.id : cash.id, source: 'apple_pay' });
      if (weekday !== 0 && weekday !== 6 && random.chance(0.5)) await write({ amount: random.sum(45000, 140000), category: 'Кафе', note: 'Обед', merchant: random.pick(LUNCH), date, accountId: random.chance(0.3) ? saderat.id : card.id });
      if (random.chance(0.12)) await write({ amount: random.sum(50000, 200000), category: 'Возврат', note: 'Скинули за обед', date, type: 'income', semanticType: 'reimbursement', accountId: saderat.id, source: 'statement' });
      if (weekday === 6) await write({ amount: random.sum(300000, 900000), category: 'Продукты', note: 'Рынок', merchant: 'Чорсу базар', date, accountId: cash.id, source: 'voice' });
      if (random.chance(0.08)) await write({ amount: random.sum(80000, 900000), category: 'Здоровье', note: 'Аптека', merchant: random.pick(HEALTH), date, source: 'statement' });
      if (random.chance(0.1)) await write({ amount: random.sum(120000, 1600000), category: 'Покупки', note: 'Покупки', merchant: random.pick(STORES), date, source: 'statement' });
      if (random.chance(0.07)) await write({ amount: random.sum(200000, 1500000), category: 'Другое', note: random.pick(['Жене', 'Маме', 'Брату Давлату', 'Детсад']), date, source: 'statement' });

      if (dayOfMonth === 1) {
        await write({ amount: 16295000, category: 'Зарплата', note: 'Зарплата за месяц', date, type: 'income', accountId: salary.id, source: 'statement' });
        await move({ kind: 'transfer', fromAccountId: salary.id, toAccountId: card.id, amountMinor: 7_000_000_00, date, note: 'С ЗП на TBC' });
        await write({ amount: 7474000, category: 'Дом', note: 'Аренда квартиры', date, accountId: salary.id });
      } else if (dayOfMonth === 5) {
        await write({ amount: random.sum(380000, 520000), category: 'Дом', note: 'Коммунальные', merchant: 'ГК РУз ПО ЭКОЛОГИИ И ОХРАНЕ ОКРУЖАЮЩЕЙ СРЕДЫ (ТАШКЕНТСКОЕ ГОРОДСКОЕ УПРАВЛЕНИЕ)', date, source: 'statement' });
        await write({ amount: 150000, category: 'Связь', note: 'Мобильная связь', merchant: 'Beeline Uzbekistan', date });
      } else if (dayOfMonth === 10) {
        await move({ kind: 'transfer', fromAccountId: card.id, toAccountId: cash.id, amountMinor: 3_000_000_00, date, note: 'Снял в банкомате' });
      } else if (dayOfMonth === 15) {
        await write({ amount: 6500000, category: 'Зарплата', note: 'Аванс', date, type: 'income', accountId: salary.id, source: 'statement' });
        await move({ kind: 'transfer', fromAccountId: salary.id, toAccountId: card.id, amountMinor: 3_000_000_00, date });
      } else if (dayOfMonth === 20) {
        const usd = random.sum(500, 1200);
        await write({ amount: usd, category: 'Фриланс', note: 'Лендинг для клиента', date, type: 'income', accountId: dollars.id, currency: 'USD' });
        await move({ kind: 'exchange', fromAccountId: dollars.id, toAccountId: card.id, fromAmountMinor: Math.floor(usd / 2) * 100, toAmountMinor: Math.floor(usd / 2) * 12780 * 100, date });
      } else if (dayOfMonth === 25) {
        await write({ amount: 5000000, category: 'Другое', note: 'На вклад', date, semanticType: 'saving_deposit', accountId: salary.id });
      }

      if (back === 9) {
        await write({ amount: 14317481, category: 'Дом', note: 'Ремонт кухни', merchant: 'OOO «STROY MARKET TASHKENT» ФИЛИАЛ ЮНУСАБАД', date, accountId: salary.id, source: 'statement' });
        await write({ amount: 85, category: 'Покупки', note: 'Подписка', merchant: 'APPLE.COM/BILL', date, accountId: dollars.id, currency: 'USD', source: 'statement' });
        await write({ amount: 163, category: 'Фриланс', note: 'Перевод от клиента', date, type: 'income', accountId: dollars.id, currency: 'USD' });
      } else if (back === 23) {
        await write({ amount: 3000000, category: 'Другое', note: 'Дал в долг Азиз ака', date, semanticType: 'debt', accountId: cash.id, source: 'voice' });
      } else if (back === 40) {
        await write({ amount: 1300000, category: 'Другое', note: 'Друг вернул долг', date, type: 'income', semanticType: 'debt', accountId: cash.id, source: 'voice' });
      } else if (back === 57) {
        await write({ amount: 12000000, category: 'Зарплата', note: 'Премия за квартал', date, type: 'income', accountId: salary.id, source: 'statement' });
      } else if (back === 70) {
        await move({ kind: 'adjustment', accountId: cash.id, balanceMinor: 985_000_00, date });
      }
      if (back < 3) await write({ amount: random.sum(30000, 250000), category: 'Другое', note: 'Перевод с карты', merchant: 'P2P UZCARD → HUMO 8600 **** 4412', date, needsReview: true, source: 'statement' });
      if (back === 0) await write({ amount: 186400, category: 'Продукты', note: 'Супермаркет', merchant: 'KORZINKA', date });
    }

    console.log(`💳 Records: ${created}, turnover in сум: ${turnover.toLocaleString('ru-RU')}`);
    console.log(`✅ Done. Outside production, send X-Dev-User-Id: ${RICH_TELEGRAM_ID} to act as this user.`);
  } finally {
    await dataSource.destroy();
  }
}

seed().catch(error => {
  console.error('❌ Seed failed:', error);
  process.exit(1);
});
