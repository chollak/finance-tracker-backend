/** What an operation of a statement was written as (#626): a record (`transactions`) or a move (`account_moves`). */
export const IMPORT_KINDS = ['record', 'move'] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

export function isImportKind(value: unknown): value is ImportKind {
  return typeof value === 'string' && (IMPORT_KINDS as readonly string[]).includes(value);
}

/** The record or move an operation became; both operations of a transfer between own cards name the one move. */
export interface ImportedTarget {
  kind: ImportKind;
  targetId: string;
}

/**
 * The operations of statements already written for the user (#626) — «эта операция уже записана прошлой загрузкой?»
 * for the review (#625). Kept whatever became of the record or move since: one the user deleted stays written, so the
 * next statement does not offer it again.
 */
export interface StatementImportLedger {
  /** The ones of `externalIds` written before, by external id; an id not written is not in the map. */
  findImported(userId: string, externalIds: readonly string[]): Promise<Map<string, ImportedTarget>>;
  /**
   * The records operations were written as or matched to, by record id: the external ids of those operations. A record
   * of one Payme row is not another Payme row's (17.12.2026: a row of the 17th found a record a Payme row of the 14th
   * had written, by the posting rule) — unless the new row is the posting that replaced the old one (#990).
   */
  linkedRecordOperations?(userId: string): Promise<Map<string, Set<string>>>;
}

/** The file an operation came from, by its external id: `payme:…` → `payme`, `tbc:…` → `tbc`. */
export function statementSourceOf(externalId: string): string {
  const colon = externalId.indexOf(':');
  return colon < 0 ? externalId : externalId.slice(0, colon);
}
