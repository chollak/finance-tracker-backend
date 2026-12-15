import { buildPaydayFacts, findPaydays, isSalaryName, isSavingsAccountName, nextPayday, AskAccount } from '../src/modules/transaction/domain/paydayFacts';
import { buildAskFacts } from '../src/modules/transaction/domain/askFacts';
import { Transaction } from '../src/modules/transaction/domain/transactionEntity';
import { addDaysToDateOnly } from '../src/shared/domain/dates/dateOnly';

function record(fields: Partial<Transaction> & Pick<Transaction, 'date' | 'amountMinor'>): Transaction {
  return {
    category: 'Еда', description: '', amount: fields.amountMinor! / 100, type: 'expense', semanticType: 'expense',
    userId: 'u1', currency: 'UZS', accountId: 'tbc', ...fields,
  };
}

const income = (date: string, sum: number, fields: Partial<Transaction> = {}) =>
  record({ date, amountMinor: sum * 100, type: 'income', semanticType: 'income', category: 'Зарплата', ...fields });

const account = (id: string, name: string, sum: number, fields: Partial<AskAccount> = {}): AskAccount =>
  ({ id, name, currency: 'UZS', balanceMinor: sum * 100, uzsMinor: sum * 100, goal: false, ...fields });

const today = '2026-12-15';

/** 100 000 сум every day for 90 days, Beeline 100 000 on the 20th of three months, salaries on the 13th and the 30th. */
function shukurLike(): Transaction[] {
  const records: Transaction[] = [];
  for (let back = 0; back < 90; back++) records.push(record({ date: addDaysToDateOnly(today, -back), amountMinor: 10_000_000 }));
  for (const date of ['2026-09-20', '2026-10-20', '2026-11-20']) {
    records.push(record({ date, amountMinor: 10_000_000, merchant: 'Beeline', category: 'Связь' }));
  }
  records.push(
    income('2026-10-30', 9_000_000),
    // The advance comes to the salary card in a category of its own: the account says it is the salary
    income('2026-11-13', 4_000_000, { category: 'Другое', accountId: 'zp' }),
    income('2026-11-30', 9_000_000),
    income('2026-12-13', 4_000_000, { category: 'Аванс' }),
    // Not a salary: a refund to the card
    income('2026-12-01', 50_000, { category: 'Кешбэк' }),
  );
  return records;
}

const accounts: AskAccount[] = [
  account('tbc', 'Карта TBC', 3_000_000),
  account('zp', 'ЗП', 5_000_000),
  account('deposit', 'Вклад TBC', 10_000_000),
  account('trip', 'Отпуск', 2_000_000, { goal: true }),
  account('usd', 'Доллары', 100, { currency: 'USD', balanceMinor: 10_000, uzsMinor: 128_000_000 }),
];

describe('«Сколько положить на вклад до зарплаты» (#978)', () => {
  it('knows salary categories and accounts, deposits and piggy banks by name', () => {
    expect(['Зарплата', 'ЗП', 'зп Davr', 'Аванс', 'Оклад'].every(isSalaryName)).toBe(true);
    expect(['Еда', 'Кешбэк', 'Отпускные', 'Ипотека', null].some(isSalaryName)).toBe(false);
    expect(['Вклад TBC', 'Депозит', 'Копилка', 'Накопления'].every(isSavingsAccountName)).toBe(true);
    expect(['Карта TBC', 'ЗП', 'Наличные'].some(isSavingsAccountName)).toBe(false);
  });

  it('finds salaries by category or salary account, one a day', () => {
    const paydays = findPaydays(shukurLike(), accounts, null);
    expect(paydays.map(p => p.day)).toEqual(['2026-10-30', '2026-11-13', '2026-11-30', '2026-12-13']);
    expect(paydays[1].amountMinor).toBe(400_000_000);
  });

  it('expects the next salary on one of the recent days of the month, a week after the last', () => {
    const paydays = [{ day: '2026-11-13', amountMinor: 1 }, { day: '2026-11-30', amountMinor: 1 }, { day: '2026-12-13', amountMinor: 1 }];
    expect(nextPayday(paydays, '2026-12-15')).toBe('2026-12-30');
    // An advance come early on the 11th is not expected again on the 13th
    expect(nextPayday([{ day: '2026-11-13', amountMinor: 1 }, { day: '2026-12-11', amountMinor: 1 }], '2026-12-12')).toBe('2027-01-11');
    // The 31st of a short month is its last day
    expect(nextPayday([{ day: '2027-01-31', amountMinor: 1 }], '2027-02-10')).toBe('2027-02-28');
    expect(nextPayday([], today)).toBeNull();
  });

  it('counts what can be put aside: spendable сум less the spending until the salary and a reserve', () => {
    const lines = buildPaydayFacts({ records: shukurLike(), accounts, today, usdRateMinor: null });
    expect(lines).toEqual([
      'Остатки счетов сейчас: Карта TBC 3 000 000 сум; ЗП 5 000 000 сум; Доллары 100 $ (≈ 1 280 000 сум).',
      'Уже отложено (вклад, копилка — не для трат): Вклад TBC 10 000 000 сум; Отпуск 2 000 000 сум.',
      'Зарплаты (доходы «Зарплата» и на счёт зарплаты): 2026-10-30 9 000 000, 2026-11-13 4 000 000, 2026-11-30 9 000 000, 2026-12-13 4 000 000.',
      'Следующая зарплата ожидается около 2026-12-30 (через 15 дн.).',
      'Обычные траты (без регулярных платежей) за последние 90 дн.: в среднем 100 000 сум в день.',
      'Регулярные платежи до 2026-12-30: Beeline 100 000 (2026-12-20); итого 100 000 сум.',
      'Расчёт «сколько можно отложить до 2026-12-30»: на счетах в сумах (без отложенного) 8 000 000 − траты до 2026-12-30 ≈ ' +
        '1 600 000 (100 000 × 15 дн. + регулярные 100 000) − запас 20% 320 000 = 6 080 000; можно отложить 6 000 000 сум.',
    ]);
  });

  it('says there is nothing to put aside when the spending eats it', () => {
    const lines = buildPaydayFacts({ records: shukurLike(), accounts: [account('tbc', 'Карта TBC', 1_000_000)], today, usdRateMinor: null });
    expect(lines[lines.length - 1]).toContain('= −920 000; отложить сейчас нечего без риска снимать до зарплаты.');
  });

  it('counts 30 days without a salary, and over the days the records cover', () => {
    const records = [record({ date: '2026-12-06', amountMinor: 5_000_000 }), record({ date: '2026-12-15', amountMinor: 5_000_000 })];
    const lines = buildPaydayFacts({ records, accounts: [account('tbc', 'Карта', 5_000_000)], today, usdRateMinor: null });
    expect(lines).toContain('Зарплата в записях не найдена: до следующего дохода считаю 30 дн.');
    expect(lines).toContain('Обычные траты (без регулярных платежей) за последние 10 дн.: в среднем 10 000 сум в день.');
    expect(lines).toContain('Регулярных платежей до 2027-01-14 не ожидается.');
    expect(lines[lines.length - 1]).toContain('можно отложить 4 600 000 сум.');
  });

  it('adds the lines to the facts only with the accounts', () => {
    const records = shukurLike();
    expect(buildAskFacts({ records, today, usdRateMinor: null })).not.toContain('Остатки счетов');
    expect(buildAskFacts({ records, today, usdRateMinor: null, accounts })).toContain('можно отложить 6 000 000 сум.');
  });
});
