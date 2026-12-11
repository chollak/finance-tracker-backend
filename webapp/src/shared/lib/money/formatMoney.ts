/**
 * Money in «Пастель» (docs/pastel/design-system.md, «Содержание и тон»):
 * sign and unit always — «−186 400 сум», «+12 500 000 сум», «420,00 USD»; digit groups by a
 * non-breaking space, decimals after a comma; сумы without fractions, USD with cents.
 * Amounts are integer minor units (hundredths) — see docs/pastel/money-model.md.
 */
export type Currency = 'UZS' | 'USD';

export const NBSP = ' ';
export const MINUS = '−';

export const CURRENCY_UNIT: Record<Currency, string> = { UZS: 'сум', USD: 'USD' };

export function groupDigits(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
}

export interface FormatMoneyOptions {
  /** 'auto' — minus for negatives only; 'always' — «+» for positives too; 'none' — no sign (analytics). */
  sign?: 'auto' | 'always' | 'none';
  /** Append «сум» / «USD». Default true. */
  unit?: boolean;
}

export function formatMinor(minor: number, currency: Currency, options: FormatMoneyOptions = {}): string {
  const { sign = 'auto', unit = true } = options;
  const negative = minor < 0;
  const abs = Math.abs(Math.round(minor));

  let body: string;
  if (currency === 'UZS') {
    body = groupDigits(String(Math.round(abs / 100)));
  } else {
    const whole = Math.floor(abs / 100);
    const cents = String(abs % 100).padStart(2, '0');
    body = `${groupDigits(String(whole))},${cents}`;
  }

  const prefix = sign === 'none' ? '' : negative ? MINUS : sign === 'always' && abs > 0 ? '+' : '';
  return `${prefix}${body}${unit ? `${NBSP}${CURRENCY_UNIT[currency]}` : ''}`;
}

/** The longest money text an account chip of «Добавить» holds whole, as «12 345 678 сум»; «−12 345 678 сум» is one more. */
export const SHORT_MONEY_MAX = 14;

/**
 * A balance for a narrow place, such as an account chip of «Добавить» (#951): `formatMinor` while it is at most
 * `SHORT_MONEY_MAX` characters, else сумы as «−12,3 млн сум», «1,25 млрд сум» (never rounded up; two digits after
 * the comma below 10, one below 100) and dollars without cents.
 */
export function formatMinorShort(minor: number, currency: Currency): string {
  const full = formatMinor(minor, currency);
  if (full.length <= SHORT_MONEY_MAX) return full;
  const abs = Math.abs(Math.round(minor));
  const prefix = minor < 0 ? MINUS : '';
  if (currency === 'USD') return `${prefix}${groupDigits(String(Math.round(abs / 100)))}${NBSP}USD`;
  const whole = Math.round(abs / 100);
  const [scale, word] = whole >= 1_000_000_000 ? [1_000_000_000, 'млрд'] : [1_000_000, 'млн'];
  const value = whole / scale;
  const digits = value < 10 ? 2 : value < 100 ? 1 : 0;
  const [int, fraction = ''] = (Math.floor(value * 10 ** digits) / 10 ** digits).toFixed(digits).split('.');
  const tail = fraction.replace(/0+$/, '');
  return `${prefix}${groupDigits(int)}${tail ? `,${tail}` : ''}${NBSP}${word}${NBSP}сум`;
}
