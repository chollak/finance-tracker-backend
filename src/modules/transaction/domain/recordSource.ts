/**
 * Where a record came from (FT-103, docs/pastel/money-model.md). `apple_pay` — a card payment the iOS app sent ready,
 * with its amount and merchant (FT-176). `statement` — an operation of a bank statement the user accepted (#626).
 */
export const RECORD_SOURCES = ['telegram', 'miniapp', 'ios_shortcut', 'apple_pay', 'receipt', 'manual', 'statement'] as const;
export type RecordSource = (typeof RECORD_SOURCES)[number];

/** The source of a card payment from Apple Pay (FT-176); set by the server, never sent by a client. */
export const APPLE_PAY_SOURCE = 'apple_pay' satisfies RecordSource;

/** The source of a record written from a bank statement (#626); set by the server, never sent by a client. */
export const STATEMENT_SOURCE = 'statement' satisfies RecordSource;

/** The source of a record written from a bank's receipt shared to the iOS app (#629); set by the server. */
export const RECEIPT_SOURCE = 'receipt' satisfies RecordSource;

export function isRecordSource(value: unknown): value is RecordSource {
  return typeof value === 'string' && (RECORD_SOURCES as readonly string[]).includes(value);
}

export type RecordCurrency = 'UZS' | 'USD';

export function isRecordCurrency(value: unknown): value is RecordCurrency {
  return value === 'UZS' || value === 'USD';
}
