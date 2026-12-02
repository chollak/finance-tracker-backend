import { AnalysisResult, ParsedTransaction } from '../domain/transcriptionService';
import { ItemWithoutAmount } from '../domain/processedTransaction';
import { aiAnswerDay } from '../domain/aiAnswer';
import { dayOfMonthNamed, latestDayOfMonth } from '../domain/phraseDay';
import { isValidDateOnly } from '../../../shared/domain/dates/dateOnly';
import { getLogger, LogCategory } from '../../../shared/application/logging';

const logger = getLogger(LogCategory.OPENAI);

const DATE_PARTS = /^\d{4}-\d{2}-(\d{2})$/;

/**
 * «коммуналка 25го» said on the 18th is the 25th of last month, as the prompt says — and gpt-4.1-mini still dates it
 * the 25th of this one (3 runs of 3, 2026-12-03). A date the AI gave that is no day up to `today` but is the day of
 * the month the phrase names is moved to the latest such day; any other date is left to the check below.
 */
function datedByNamedDay(parsed: AnalysisResult, text: string, today: string): AnalysisResult {
  const day = dayOfMonthNamed(text);
  if (day === null) return parsed;
  const redated = <T extends { date?: string }>(item: T): T => {
    const named = Number(DATE_PARTS.exec(item.date ?? '')?.[1]) === day;
    const upToToday = isValidDateOnly(item.date) && item.date <= today;
    return named && !upToToday ? { ...item, date: latestDayOfMonth(day, today) } : item;
  };
  return {
    ...parsed,
    transactions: parsed.transactions.map(redated),
    ...(parsed.withoutAmount ? { withoutAmount: parsed.withoutAmount.map(redated) } : {}),
  };
}

/** What was wrong with a record of the answer; only the kinds go to the log, never the values (#269). */
type Problem = 'negative_amount' | 'date' | 'type';

function checkedRecord(record: ParsedTransaction, today: string, problems: Problem[]): ParsedTransaction {
  const day = aiAnswerDay(record.date, today);
  const negative = record.amount < 0;
  const foreignType = record.type !== 'income' && record.type !== 'expense';
  // An ISO time is its day (`aiAnswerDay`), nothing to check
  if (!negative && !day.doubtful && !foreignType) return day.date === record.date ? record : { ...record, date: day.date };
  if (negative) problems.push('negative_amount');
  if (day.doubtful) problems.push('date');
  if (foreignType) problems.push('type');
  return {
    ...record,
    amount: Math.abs(record.amount),
    type: foreignType ? 'expense' : record.type,
    date: day.date,
    needsReview: true,
  };
}

function checkedItem(item: ItemWithoutAmount, today: string, problems: Problem[]): ItemWithoutAmount {
  // An item asked before FT-182 has no date: the answer's day writes it, nothing to check
  if (item.date === undefined) return item;
  const day = aiAnswerDay(item.date, today);
  if (!day.doubtful) return day.date === item.date ? item : { ...item, date: day.date };
  problems.push('date');
  return { ...item, date: day.date, needsReview: true };
}

/**
 * The AI's answer, checked before anything is written (#300): a negative amount is its modulus, a date that is no
 * real day up to the day of input is that day, a type outside «income»/«expense» is an expense — each to check
 * («Нужно проверить»), never dropped. The amount as a number is the parser's (`aiAnswerAmount`): only it sees the
 * string the model sent. A day of the month the phrase names («25го») is read from the phrase first. Checking an
 * answer twice changes nothing.
 */
export function checkAiAnswer(answer: AnalysisResult, text: string, today: string): AnalysisResult {
  const parsed = datedByNamedDay(answer, text, today);
  const problems: Problem[] = [];
  const transactions = parsed.transactions.map(record => checkedRecord(record, today, problems));
  const withoutAmount = parsed.withoutAmount?.map(item => checkedItem(item, today, problems));
  if (problems.length > 0) {
    logger.warn('The AI answer was corrected before writing', {
      negativeAmount: problems.filter(problem => problem === 'negative_amount').length,
      date: problems.filter(problem => problem === 'date').length,
      type: problems.filter(problem => problem === 'type').length,
    });
  }
  return { ...parsed, transactions, ...(withoutAmount ? { withoutAmount } : {}) };
}
