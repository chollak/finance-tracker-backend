import type { PastelColor } from '@/shared/lib/pastel/categoryColors';

export interface FirstRecordExample {
  /** What goes into the field: a phrase as one writes it to a friend. */
  phrase: string;
  /** What Kapelka makes of it, under the phrase. */
  result: string;
  /** The category the result names, for its circle. */
  category: string;
  color: PastelColor;
}

/**
 * Three phrases of the empty Home (#816, redesign 2026-12 «один экран — один вопрос»): an amount with «к», an income
 * and a day — what the parse understands, shown before the first record instead of a paragraph about it.
 */
export const FIRST_RECORD_EXAMPLES: readonly FirstRecordExample[] = [
  { phrase: 'Кофе 25к', result: 'Станет: Кафе · −25\u00a0000', category: 'Кафе', color: 'rose' },
  { phrase: 'Зарплата 12 млн', result: 'Станет: Зарплата · +12\u00a0000\u00a0000', category: 'Зарплата', color: 'mint' },
  { phrase: 'Вчера такси 30к', result: 'Станет: Транспорт · вчера', category: 'Транспорт', color: 'sky' },
];
