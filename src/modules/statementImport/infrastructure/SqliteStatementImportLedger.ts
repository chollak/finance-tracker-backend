import { DataSource, In, Repository } from 'typeorm';
import { AppDataSource } from '../../../shared/infrastructure/database/database.config';
import { StatementImport } from '../../../shared/infrastructure/database/entities/StatementImport';
import { ImportedTarget, StatementImportLedger, isImportKind, statementSourceOf } from '../domain/statementLedger';

/** SQLite takes at most 32 766 parameters in a statement; a statement of a year is a few thousand operations. */
export const LOOKUP_CHUNK = 500;

export function chunksOf<T>(items: readonly T[], size: number = LOOKUP_CHUNK): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) chunks.push(items.slice(start, start + size));
  return chunks;
}

/** `statement_imports` read by external id (#626); the review of a statement (#625) asks it on the app's connection. */
export class SqliteStatementImportLedger implements StatementImportLedger {
  constructor(private dataSource: DataSource = AppDataSource) {}

  async findImported(userId: string, externalIds: readonly string[]): Promise<Map<string, ImportedTarget>> {
    return findImportedIn(this.dataSource.getRepository(StatementImport), userId, externalIds);
  }

  async linkedRecordSources(userId: string): Promise<Map<string, Set<string>>> {
    const rows = await this.dataSource.getRepository(StatementImport).find({
      select: { externalId: true, targetId: true }, where: { userId, kind: 'record' },
    });
    const sources = new Map<string, Set<string>>();
    for (const row of rows) {
      const known = sources.get(row.targetId) ?? new Set<string>();
      known.add(statementSourceOf(row.externalId));
      sources.set(row.targetId, known);
    }
    return sources;
  }
}

/** The lookup itself, over any connection: the commit runs it inside its own transaction. */
export async function findImportedIn(
  repository: Repository<StatementImport>,
  userId: string,
  externalIds: readonly string[]
): Promise<Map<string, ImportedTarget>> {
  const found = new Map<string, ImportedTarget>();
  for (const chunk of chunksOf([...new Set(externalIds)])) {
    const rows = await repository.find({ where: { userId, externalId: In(chunk) } });
    for (const row of rows) {
      if (isImportKind(row.kind)) found.set(row.externalId, { kind: row.kind, targetId: row.targetId });
    }
  }
  return found;
}
