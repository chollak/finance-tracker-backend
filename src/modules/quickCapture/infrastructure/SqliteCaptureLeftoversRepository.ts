import { DataSource, Repository } from 'typeorm';
import { AppDataSource } from '../../../shared/infrastructure/database/database.config';
import { CaptureLeftover } from '../../../shared/infrastructure/database/entities/CaptureLeftover';
import {
  CaptureLeftovers,
  CaptureLeftoversStore,
  CapturedNotWritten,
  CapturedWithoutAmount,
} from '../domain/quickCaptureTypes';

/** `capture_leftovers` (#440): a row per phrase that left something out, the two lists as JSON. */
export class SqliteCaptureLeftoversRepository implements CaptureLeftoversStore {
  private repository: Repository<CaptureLeftover>;

  constructor(dataSource: DataSource = AppDataSource) {
    this.repository = dataSource.getRepository(CaptureLeftover);
  }

  async find(userId: string, clientId: string): Promise<CaptureLeftovers | null> {
    const row = await this.repository.findOne({ where: { userId, clientId } });
    if (!row) return null;
    const notWritten = parseList(row.notWritten, isNotWritten);
    const withoutAmount = parseList(row.withoutAmount, isWithoutAmount);
    return notWritten && withoutAmount ? { notWritten, withoutAmount } : null;
  }

  /** The first answer's: a phrase is written once per client id, so a row already there is kept as it is. */
  async save(userId: string, clientId: string, leftovers: CaptureLeftovers): Promise<void> {
    await this.repository
      .createQueryBuilder()
      .insert()
      .values({
        userId,
        clientId,
        notWritten: JSON.stringify(leftovers.notWritten),
        withoutAmount: JSON.stringify(leftovers.withoutAmount),
      })
      .orIgnore()
      .execute();
  }

  /** `created_at` is written by SQLite's `datetime('now')`: UTC, «YYYY-MM-DD HH:MM:SS», compared as such. */
  async purgeOlderThan(before: Date): Promise<number> {
    const cutoff = before.toISOString().slice(0, 19).replace('T', ' ');
    const result = await this.repository
      .createQueryBuilder()
      .delete()
      .where('datetime("created_at") < datetime(:cutoff)', { cutoff })
      .execute();
    return result.affected ?? 0;
  }
}

/** The list, or `null` when the text is not a list of such items — a row written by hand is no answer. */
function parseList<T>(text: string, isItem: (value: unknown) => value is T): T[] | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) && parsed.every(isItem) ? parsed : null;
  } catch {
    return null;
  }
}

function isNotWritten(value: unknown): value is CapturedNotWritten {
  const item = value as Partial<CapturedNotWritten> | null;
  return typeof item === 'object' && item !== null && typeof item.description === 'string' && typeof item.reason === 'string';
}

function isWithoutAmount(value: unknown): value is CapturedWithoutAmount {
  const item = value as Partial<CapturedWithoutAmount> | null;
  return typeof item === 'object' && item !== null
    && typeof item.description === 'string'
    && typeof item.category === 'string'
    && (item.type === 'income' || item.type === 'expense');
}
