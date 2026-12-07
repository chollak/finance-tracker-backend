import { createHash } from 'crypto';
import { StatementOperation } from './statementOperation';

/**
 * An operation before its id, as the parsers build it: with the bank's own id when the file has one, otherwise with
 * the row's own cells (`rawKey`) the id is made of.
 */
export type OperationWithoutId = Omit<StatementOperation, 'externalId'> & { bankId?: string; rawKey?: string };

/** 80 bits of SHA-256: no two rows of one user's statements will meet. */
const HASH_HEX_LENGTH = 20;

/**
 * What makes a row the same row in the next file: its own cells when the parser gives them, otherwise what it read of
 * them — never the state, which changes when the row is posted.
 */
function rowKey(op: OperationWithoutId): string {
  if (op.rawKey !== undefined) return JSON.stringify([op.source, op.rawKey]);
  return JSON.stringify([
    op.source, op.cardLast4, op.occurredAt, op.amountMinor, op.currency, op.direction, op.kind, op.merchant,
    op.originalAmount ?? null, op.originalCurrency ?? null,
  ]);
}

/**
 * Stable ids for the operations of one file (#624). The bank's own id when the file has one (TBC's «ID транзакции»):
 * `tbc:<id>`, and `tbc:<id>:2` should the file hold it twice. Otherwise (Payme, a TBC row without it) `<source>:<hash>:<n>` — the hash of the row's own
 * cells, so a change to the parser keeps the ids — `n` counting equal rows in file order. The same file loaded again, or a longer one with the same rows, gives the same ids.
 */
export function withExternalIds(operations: OperationWithoutId[]): StatementOperation[] {
  const seen = new Map<string, number>();
  return operations.map(({ bankId, rawKey, ...op }) => {
    const base = bankId
      ? `${op.source}:${bankId}`
      : `${op.source}:${createHash('sha256').update(rowKey({ ...op, rawKey })).digest('hex').slice(0, HASH_HEX_LENGTH)}`;
    const repeat = (seen.get(base) ?? 0) + 1;
    seen.set(base, repeat);
    const suffix = bankId ? (repeat > 1 ? `:${repeat}` : '') : `:${repeat}`;
    return { ...op, externalId: `${base}${suffix}` };
  });
}
