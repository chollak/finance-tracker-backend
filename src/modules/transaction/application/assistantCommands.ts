import { Transaction } from '../domain/transactionEntity';
import { TransactionRepository } from '../domain/transactionRepository';
import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { ErrorFactory, NotFoundError } from '../../../shared/domain/errors/AppError';
import { isValidDateOnly } from '../../../shared/domain/dates/dateOnly';
import { isMinorInteger } from '../../../shared/domain/money/money';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import {
  AssistantTurn, BULK_LIMIT, CHOICE_LIMIT, describeEdit, EditFields, editFieldsOf, findRecords, previousFields, recordLabel,
} from '../domain/assistantCommand';
import { UpdateTransactionUseCase } from './updateTransaction';
import { DeleteTransactionUseCase, RestoreTransactionUseCase } from './deleteTransaction';

const logger = getLogger(LogCategory.TRANSACTION);

/**
 * A step the assistant offers or has made (#896). Clients send it back as they got it to `POST /api/ask/apply` — to
 * confirm, to choose or to undo; the server checks it again there: the records must be the person's own.
 */
export type AssistantAction =
  | { kind: 'update'; edits: Array<{ id: string; fields: EditFields }> }
  | { kind: 'delete'; ids: string[] }
  | { kind: 'restore'; ids: string[] };

/** The part of an assistant's reply beyond its text. */
export interface AssistantOutcome {
  /** Records were changed: clients read them again. `undo` puts them back as they were. */
  done?: { undo: AssistantAction };
  /** Nothing changes until the person confirms: a delete, or an edit of several records. */
  confirm?: { label: string; action: AssistantAction };
  /** Several records fit: the person picks one, and the pick is the action. */
  choices?: Array<{ label: string; action: AssistantAction }>;
}

export interface AssistantReply extends AssistantOutcome {
  text: string;
}

export const NOT_FOUND_TEXT = 'Не нашёл такую запись. Уточните день, сумму или что это было.';
export const NOTHING_TO_CHANGE_TEXT = 'Не понял, что поменять в записи. Скажите, например: «поправь на 35 тысяч».';

const EDIT_KEYS = new Set(['amountMinor', 'date', 'description', 'category', 'categoryId', 'type']);

function idsOf(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > BULK_LIMIT) return null;
  return value.every(id => typeof id === 'string' && id.trim().length > 0 && id.length <= 64) ? value as string[] : null;
}

function fieldsOf(value: unknown): EditFields | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  const keys = Object.keys(fields);
  if (keys.length === 0 || keys.some(key => !EDIT_KEYS.has(key))) return null;
  if (fields.amountMinor !== undefined && !(isMinorInteger(fields.amountMinor) && fields.amountMinor > 0)) return null;
  if (fields.date !== undefined && !isValidDateOnly(fields.date)) return null;
  if (fields.description !== undefined && fields.description !== null && typeof fields.description !== 'string') return null;
  for (const key of ['category', 'categoryId']) {
    if (fields[key] !== undefined && (typeof fields[key] !== 'string' || !(fields[key]).trim())) return null;
  }
  if (fields.type !== undefined && fields.type !== 'income' && fields.type !== 'expense') return null;
  return fields;
}

/** An action as a client sent it back; null when it is not one the assistant gives. */
export function parseAssistantAction(value: unknown): AssistantAction | null {
  if (!value || typeof value !== 'object') return null;
  const action = value as Record<string, unknown>;
  if (action.kind === 'delete' || action.kind === 'restore') {
    const ids = idsOf(action.ids);
    return ids ? { kind: action.kind, ids } : null;
  }
  if (action.kind === 'update' && Array.isArray(action.edits) && action.edits.length > 0 && action.edits.length <= BULK_LIMIT) {
    const edits: Array<{ id: string; fields: EditFields }> = [];
    for (const entry of action.edits as unknown[]) {
      const edit = entry as Record<string, unknown> | null;
      const ids = idsOf([edit?.id]);
      const fields = fieldsOf(edit?.fields);
      if (!ids || !fields) return null;
      edits.push({ id: ids[0], fields });
    }
    return { kind: 'update', edits };
  }
  return null;
}

function plural(count: number, one: string, few: string, many: string): string {
  const tens = count % 100;
  const units = count % 10;
  if (tens >= 11 && tens <= 14) return many;
  if (units === 1) return one;
  if (units >= 2 && units <= 4) return few;
  return many;
}

/**
 * Commands over the person's records (#896): what a turn of the AI finds and offers, and the actions confirmed. The
 * rules: one record found for sure is edited at once, with «Отменить»; a delete, and an edit of several records, waits
 * for a confirmation; several records that fit, or ones found only by dropping a condition, are offered to choose from.
 */
export class AssistantCommands {
  constructor(
    private repository: TransactionRepository,
    private updates: UpdateTransactionUseCase,
    private deletes: DeleteTransactionUseCase,
    private restores: RestoreTransactionUseCase
  ) {}

  /** The reply to a command turn over `records` — the person's own. */
  async run(turn: Exclude<AssistantTurn, { kind: 'answer' }>, records: Transaction[], userId: string, today: string): Promise<Result<AssistantReply>> {
    const found = findRecords(records, turn.target, today);
    logger.info('Assistant command', { kind: turn.kind, found: found.records.length, exact: found.exact, all: turn.target.all === true });
    if (found.records.length === 0) return ResultHelper.success({ text: NOT_FOUND_TEXT });

    const several = found.records.length > 1;
    const bulk = several && turn.target.all === true && found.exact;
    const offered = bulk ? found.records.slice(0, BULK_LIMIT) : found.records.slice(0, CHOICE_LIMIT);
    const ids = (list: Transaction[]) => list.map(record => record.id as string);

    if (turn.kind === 'delete') {
      if (several && !bulk) {
        return ResultHelper.success({
          text: 'Какую запись удалить?',
          choices: offered.map(record => ({ label: recordLabel(record, today), action: { kind: 'delete', ids: [record.id as string] } })),
        });
      }
      const text = offered.length === 1
        ? `Удалить «${recordLabel(offered[0], today)}»?`
        : `Удалить ${offered.length} ${plural(offered.length, 'запись', 'записи', 'записей')}?\n` + offered.map(record => recordLabel(record, today)).join('\n');
      return ResultHelper.success({ text, confirm: { label: 'Удалить', action: { kind: 'delete', ids: ids(offered) } } });
    }

    const fields = editFieldsOf(turn.changes);
    if (!fields) return ResultHelper.success({ text: NOTHING_TO_CHANGE_TEXT });
    const editOf = (record: Transaction) => ({ id: record.id as string, fields });

    if (several && !bulk) {
      return ResultHelper.success({
        text: 'Какую запись поправить?',
        choices: offered.map(record => ({ label: recordLabel(record, today), action: { kind: 'update', edits: [editOf(record)] } })),
      });
    }
    if (bulk) {
      return ResultHelper.success({
        text: `Поправить ${offered.length} ${plural(offered.length, 'запись', 'записи', 'записей')}?\n` + offered.map(record => recordLabel(record, today)).join('\n'),
        confirm: { label: 'Поправить', action: { kind: 'update', edits: offered.map(editOf) } },
      });
    }
    if (!found.exact) {
      return ResultHelper.success({
        text: `Эту запись поправить? ${recordLabel(offered[0], today)}`,
        choices: [{ label: recordLabel(offered[0], today), action: { kind: 'update', edits: [editOf(offered[0])] } }],
      });
    }
    return this.apply(userId, { kind: 'update', edits: [editOf(offered[0])] }, today);
  }

  /**
   * Makes an action the person confirmed, chose or undoes. Every record must be theirs — one that is not, or is not
   * found, fails the whole action before anything is written.
   */
  async apply(userId: string, action: AssistantAction, today: string): Promise<Result<AssistantReply>> {
    const ids = action.kind === 'update' ? action.edits.map(edit => edit.id) : action.ids;
    const records = new Map<string, Transaction>();
    for (const id of ids) {
      const record = await this.repository.findByIdIncludingDeleted(id);
      if (!record || record.userId !== userId || record.isArchived) return ResultHelper.failure(new NotFoundError('Transaction', id));
      records.set(id, record);
    }

    if (action.kind === 'delete') {
      for (const id of ids) {
        const result = await this.deletes.execute({ id });
        if (!result.success) return ResultHelper.failure(result.error);
      }
      const text = ids.length === 1 ? `Удалил «${recordLabel(records.get(ids[0])!, today)}».` : `Удалил ${ids.length} ${plural(ids.length, 'запись', 'записи', 'записей')}.`;
      return ResultHelper.success({ text, done: { undo: { kind: 'restore', ids } } });
    }

    if (action.kind === 'restore') {
      for (const id of ids) {
        const result = await this.restores.execute({ id });
        if (!result.success) return ResultHelper.failure(result.error);
      }
      return ResultHelper.success({ text: 'Вернул как было.', done: { undo: { kind: 'delete', ids } } });
    }

    const undo: Array<{ id: string; fields: EditFields }> = [];
    const changed: string[] = [];
    for (const edit of action.edits) {
      const before = records.get(edit.id)!;
      if (before.deletedAt) return ResultHelper.failure(ErrorFactory.validation('The record is deleted', 'action'));
      const result = await this.updates.execute({ id: edit.id, ...edit.fields });
      if (!result.success) return ResultHelper.failure(result.error);
      undo.push({ id: edit.id, fields: previousFields(before, edit.fields) });
      const what = describeEdit(before, result.data, today);
      if (what) changed.push(`${recordLabel(result.data, today).split(' · ')[0]}: ${what}`);
    }
    const text = changed.length === 0
      ? 'Запись уже такая — менять нечего.'
      : changed.length === 1 ? `Поправил. ${changed[0]}.` : `Поправил ${changed.length} ${plural(changed.length, 'запись', 'записи', 'записей')}.`;
    return ResultHelper.success({ text, done: { undo: { kind: 'update', edits: undo } } });
  }
}
