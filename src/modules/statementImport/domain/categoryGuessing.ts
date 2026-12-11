import { Category } from '../../category/domain/category';
import { merchantKey } from '../../voiceProcessing/domain/lessonWords';
import { matchMerchantRule } from '../../voiceProcessing/domain/merchantRuleMatch';
import { categoryNamedBy } from '../../voiceProcessing/domain/categoryGuess';
import { CategoryGuess } from './statementReview';
import { StatementOperationKind } from './statementOperation';

/**
 * The category of a new operation of a statement (#625), in this order:
 * 0. `lesson` too — the user's own rule «магазин → категория» for this merchant (roadmap №4; `matchMerchantRule`), sure;
 * 1. `lesson` — the starter category a payment correction tied to exactly this merchant (FT-184), sure: the user said so;
 * 2. `history` — the category of the user's own records at this merchant (by `merchantKey`), and of the records this
 *    statement found already written for rows of this merchant — the bank names a shop its own way, Apple Pay its own.
 *    Sure when at least two records agree and none says otherwise; one record, or records that differ, is a guess;
 * 3. `words` — a spending whose merchant names one category by the dictionary of the phrases (#927): «YANDEX GO» is
 *    «Транспорт», «TASHKENT METRO» too. A guess: the bank's name of a shop may say more than it is;
 * 4. `kind` — cashback and interest go to their starter categories surely; money back for a purchase to «Возврат» as
 *    a guess.
 * Only visible categories are guessed. Nothing found — the user is asked.
 */

export type RecordType = 'expense' | 'income';

/** Categories of records by merchant key and type: how many records went to each category. */
export type MerchantHistory = Map<string, Map<string, number>>;

const historyKey = (key: string, type: RecordType) => `${type}\u0000${key}`;

/** Adds one record's category at its merchant to the history; a merchant without words (`7777`) adds nothing. */
export function addToHistory(history: MerchantHistory, merchant: string | undefined, type: RecordType, categoryId: string | undefined): void {
  const key = merchant ? merchantKey(merchant) : '';
  if (!key || !categoryId) return;
  const counts = history.get(historyKey(key, type)) ?? new Map<string, number>();
  counts.set(categoryId, (counts.get(categoryId) ?? 0) + 1);
  history.set(historyKey(key, type), counts);
}

const KIND_PRESETS: Partial<Record<StatementOperationKind, { presetKey: string; sure: boolean }>> = {
  cashback: { presetKey: 'cashback', sure: true },
  interest: { presetKey: 'interest', sure: true },
  purchase: { presetKey: 'refund', sure: false },
};

export interface GuessInput {
  merchant: string;
  type: RecordType;
  kind: StatementOperationKind;
}

export interface GuessContext {
  categories: readonly Category[];
  learnedMerchants: ReadonlyMap<string, string>;
  /** `merchantKey` → category id of the user's rules (roadmap №4); optional for callers without them. */
  merchantRules?: ReadonlyMap<string, string>;
  history: MerchantHistory;
}

export function guessCategory(input: GuessInput, context: GuessContext): CategoryGuess | null {
  const visible = context.categories.filter(category => !category.isHidden && category.type === input.type);
  const key = input.merchant ? merchantKey(input.merchant) : '';
  if (key) {
    const ruled = input.type === 'expense' && context.merchantRules ? matchMerchantRule(context.merchantRules, input.merchant) : undefined;
    const rule = ruled ? visible.find(category => category.id === ruled) : undefined;
    if (rule) return guessOf(rule, 'lesson', true);

    const learned = input.type === 'expense' ? context.learnedMerchants.get(key) : undefined;
    const lesson = learned ? visible.find(category => category.presetKey === learned) : undefined;
    if (lesson) return guessOf(lesson, 'lesson', true);

    const fromHistory = historyGuess(context.history.get(historyKey(key, input.type)), visible);
    if (fromHistory) return fromHistory;

    const named = input.type === 'expense' ? categoryNamedBy(input.merchant, visible, new Map()) : null;
    if (named) return guessOf(named, 'words', false);
  }
  const byKind = input.type === 'income' ? KIND_PRESETS[input.kind] : undefined;
  const preset = byKind ? visible.find(category => category.presetKey === byKind.presetKey) : undefined;
  return preset && byKind ? guessOf(preset, 'kind', byKind.sure) : null;
}

function historyGuess(counts: Map<string, number> | undefined, visible: readonly Category[]): CategoryGuess | null {
  if (!counts) return null;
  const known = [...counts.entries()]
    .map(([id, count]) => ({ category: visible.find(category => category.id === id), count }))
    .filter((entry): entry is { category: Category; count: number } => entry.category !== undefined)
    .sort((a, b) => b.count - a.count || a.category.sortOrder - b.category.sortOrder);
  if (known.length === 0) return null;
  const [top] = known;
  // Records of a hidden category count against a sure guess too: the user once put this merchant elsewhere
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  return guessOf(top.category, 'history', top.count >= 2 && top.count === total);
}

function guessOf(category: Category, by: CategoryGuess['by'], sure: boolean): CategoryGuess {
  return { id: category.id, name: category.name, color: category.color, by, sure };
}
