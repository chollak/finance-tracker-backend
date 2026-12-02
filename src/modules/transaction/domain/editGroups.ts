import { minorOf } from '../../../shared/domain/money/money';
import { normalizeNeedsReview, Transaction } from './transactionEntity';

/**
 * An edit with `expected` (#480, ios-offline-sync.md, section 4): the iOS app edits its copy without a connection and
 * sends, next to the new values, the values it saw. The fields of `PUT` fall into groups that are written only whole.
 */
export type EditField =
  | 'amountMinor' | 'currency' | 'accountId' | 'type' | 'semanticType' | 'categoryId' | 'needsReview'
  | 'description' | 'merchant' | 'date';

/** A field's value as compared (FT-248): the amount in minor units, the day as written, no note or merchant is ''. */
export type EditValues = Partial<Record<EditField, string | number | boolean>>;

export interface EditConflict {
  field: EditField;
  value: unknown;
}

interface EditGroup {
  name: 'money' | 'kind' | 'category' | 'note' | 'merchant' | 'day';
  /** What the group writes. */
  fields: readonly EditField[];
  /** What it compares: the category checks the record's type too — a category belongs to a type. */
  compared: readonly EditField[];
}

const group = (name: EditGroup['name'], fields: EditField[], compared: EditField[] = fields): EditGroup => ({ name, fields, compared });

export const EDIT_GROUPS: readonly EditGroup[] = [
  // An amount is in the minor units of its currency, the currency is the account's (FT-103)
  group('money', ['amountMinor', 'currency', 'accountId']),
  // An expense with semanticType income is a record totals and balances count differently
  group('kind', ['type', 'semanticType']),
  // «?» confirmed belongs to the category the phone saw
  group('category', ['categoryId', 'needsReview'], ['categoryId', 'needsReview', 'type']),
  group('note', ['description']),
  group('merchant', ['merchant']),
  group('day', ['date']),
];

const KIND = EDIT_GROUPS.find(g => g.name === 'kind')!;
const CATEGORY = EDIT_GROUPS.find(g => g.name === 'category')!;

/** The stored record's values, compared the way FT-248 compares an edit with the record. */
export function storedEditValues(record: Transaction): Required<EditValues> {
  return {
    amountMinor: minorOf(record),
    currency: record.currency ?? 'UZS',
    accountId: record.accountId ?? '',
    type: record.type,
    semanticType: record.semanticType ?? record.type,
    categoryId: record.categoryId ?? '',
    needsReview: normalizeNeedsReview(record.needsReview),
    // Trimmed as `expected` is (`textEdit`): a value kept with spaces around it would otherwise never match (#491)
    description: record.description?.trim() ?? '',
    merchant: record.merchant?.trim() ?? '',
    date: record.date,
  };
}

/**
 * The stored value of a field as the record shows it: the note and the merchant as kept, not trimmed as compared
 * (#495); no merchant is null, as in the history.
 */
function shownValue(record: Transaction, field: EditField): unknown {
  if (field === 'merchant') return record.merchant || null;
  if (field === 'description') return record.description ?? '';
  return storedEditValues(record)[field];
}

export interface GroupedEditPlan {
  /** The sent fields to write: those of the groups the server still held as the phone saw them. */
  write: ReadonlySet<EditField>;
  /** Every field of each group that was changed elsewhere, with the server's value. */
  conflicts: EditConflict[];
}

/** The fields `expected` must carry for this edit, or the first group short of one. */
export function missingExpected(sent: EditValues, expected: EditValues): EditField[] {
  const required = new Set<EditField>();
  for (const g of groupsOf(sent)) g.compared.forEach(field => required.add(field));
  // A new type moves the category (resolveCategoryForUpdate): it is checked as a group even when not sent
  if (sent.type !== undefined && sent.type !== expected.type) CATEGORY.compared.forEach(field => required.add(field));
  return [...required].filter(field => expected[field] === undefined);
}

const groupsOf = (sent: EditValues): EditGroup[] => EDIT_GROUPS.filter(g => g.fields.some(field => sent[field] !== undefined));

type GroupState = 'same' | 'write' | 'conflict';

/**
 * What an edit with `expected` writes. For each group the edit sends:
 * 1. the server already holds the new values (expected with the sent ones over it) — nothing, a repeat;
 * 2. the server holds what the phone saw — the group is written;
 * 3. otherwise it was changed elsewhere after the phone saw it — the group stays whole and all its fields are conflicts.
 * Groups are independent but for the type: a new type is written only when the category is still what the phone saw
 * (else the server would carry the Mini App's category over to «Другое» of the new type, silently), and a new category
 * sent with a new type is written only with it (a category belongs to its type).
 */
export function planGroupedEdit(record: Transaction, sent: EditValues, expected: EditValues): GroupedEditPlan {
  const stored = storedEditValues(record);
  const same = (fields: readonly EditField[], values: EditValues) => fields.every(field => stored[field] === values[field]);
  const stateOf = (g: EditGroup, newValues: EditValues): GroupState => {
    if (same(g.compared, newValues)) return 'same';
    return same(g.compared, expected) ? 'write' : 'conflict';
  };
  const newValuesOf = (g: EditGroup): EditValues => ({
    ...Object.fromEntries(g.compared.map(field => [field, expected[field]])),
    ...Object.fromEntries(g.compared.filter(field => sent[field] !== undefined).map(field => [field, sent[field]])),
  });

  const states = new Map<EditGroup, GroupState>(groupsOf(sent).map(g => [g, stateOf(g, newValuesOf(g))]));
  const typeChanges = sent.type !== undefined && sent.type !== expected.type;
  if (typeChanges && states.get(KIND) === 'write') {
    const categoryState = states.get(CATEGORY) ?? (same(['categoryId', 'needsReview'], expected) ? 'write' : 'conflict');
    if (categoryState === 'conflict') {
      states.set(KIND, 'conflict');
      states.set(CATEGORY, 'conflict');
    }
  }
  if (typeChanges && states.get(KIND) === 'conflict' && states.has(CATEGORY)) states.set(CATEGORY, 'conflict');

  const write = new Set<EditField>();
  const conflicts: EditConflict[] = [];
  for (const g of EDIT_GROUPS) {
    const state = states.get(g);
    if (state === 'write') g.fields.filter(field => sent[field] !== undefined).forEach(field => write.add(field));
    if (state === 'conflict') g.fields.forEach(field => conflicts.push({ field, value: shownValue(record, field) }));
  }
  return { write, conflicts };
}
