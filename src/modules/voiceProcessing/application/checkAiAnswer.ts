import { AnalysisResult, ParsedTransaction } from '../domain/transcriptionService';
import { ItemWithoutAmount } from '../domain/processedTransaction';
import { aiAnswerDay } from '../domain/aiAnswer';
import { getLogger, LogCategory } from '../../../shared/application/logging';

const logger = getLogger(LogCategory.OPENAI);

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
 * string the model sent. Checking an answer twice changes nothing.
 */
export function checkAiAnswer(parsed: AnalysisResult, today: string): AnalysisResult {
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
