import { groupDigits } from './formatMoney';

/**
 * The largest amount of one record: 1 000 000 000 сум (or dollars), in minor units — the server's
 * `MAX_RECORD_AMOUNT_MINOR` (`src/shared/application/validation/validators.ts`); `tests/recordAmountLimit.test.ts`
 * keeps the two equal (#422). Without a connection the device refuses more at once: the server would refuse it later.
 */
export const MAX_RECORD_AMOUNT_MINOR = 100_000_000_000;

export function overRecordLimit(amountMinor: number): boolean {
  return amountMinor > MAX_RECORD_AMOUNT_MINOR;
}

/** «сумма больше 1 000 000 000» — the reason the server's refusal is said with (#558), wherever it is said. */
export const AMOUNT_TOO_LARGE = `сумма больше ${groupDigits(String(MAX_RECORD_AMOUNT_MINOR / 100))}`;
