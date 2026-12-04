import { createHash } from 'crypto';
import { StatementOperation } from './statementOperation';

/** An operation before its id: what the parsers build. */
export type OperationWithoutId = Omit<StatementOperation, 'externalId'>;

/** 80 bits of SHA-256: no two rows of one user's statements will meet. */
const HASH_HEX_LENGTH = 20;

/**
 * What makes a row the same row in the next file: everything the bank wrote about it except «Ожидается», which goes
 * when the row is posted.
 */
function rowKey(op: OperationWithoutId): string {
  return JSON.stringify([
    op.source, op.cardLast4, op.occurredAt, op.amountMinor, op.currency, op.direction, op.kind, op.merchant,
    op.originalAmount ?? null, op.originalCurrency ?? null,
  ]);
}

/**
 * Stable ids for the operations of one file (#624): `<source>:<hash>:<n>`, `n` counting equal rows in file order. The
 * same file loaded again, or a longer one with the same rows, gives the same ids. Neither TBC nor Payme writes an id of
 * its own into the file, so the hash stands for it.
 */
export function withExternalIds(operations: OperationWithoutId[]): StatementOperation[] {
  const seen = new Map<string, number>();
  return operations.map(op => {
    const hash = createHash('sha256').update(rowKey(op)).digest('hex').slice(0, HASH_HEX_LENGTH);
    const repeat = (seen.get(hash) ?? 0) + 1;
    seen.set(hash, repeat);
    return { ...op, externalId: `${op.source}:${hash}:${repeat}` };
  });
}
