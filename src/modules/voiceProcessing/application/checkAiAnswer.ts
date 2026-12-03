import { AnalysisResult, ParsedTransaction } from '../domain/transcriptionService';
import { ItemWithoutAmount } from '../domain/processedTransaction';
import { aiAnswerCalendarDay, aiAnswerDay } from '../domain/aiAnswer';
import { dayOfMonthNamed, latestDayOfMonth } from '../domain/phraseDay';
import { namesDollarsByAdjectiveOnly, namesSum, readTextAmounts, TextAmount } from '../domain/textAmounts';
import { detectPaymentHints } from '../domain/paymentHints';
import { expandShortenedThousands } from './captureMoney';
import { isValidDateOnly } from '../../../shared/domain/dates/dateOnly';
import { getLogger, LogCategory } from '../../../shared/application/logging';

const logger = getLogger(LogCategory.OPENAI);

const DATE_PARTS = /^\d{4}-\d{2}-(\d{2})$/;

/**
 * «коммуналка 25го» said on the 18th is the 25th of last month, as the prompt says — and gpt-4.1-mini still dates it
 * the 25th of this one (3 runs of 3, 2026-12-03). A date the AI gave that is no day up to `today` but is the day of
 * the month the phrase names is moved to the latest such day; any other date is left to the check below. An ISO time
 * is read by its calendar day, as the check reads it (#506).
 */
function datedByNamedDay(parsed: AnalysisResult, text: string, today: string): AnalysisResult {
  const day = dayOfMonthNamed(text);
  if (day === null) return parsed;
  const redated = <T extends { date?: string }>(item: T): T => {
    const date = aiAnswerCalendarDay(item.date);
    const named = Number(DATE_PARTS.exec(date)?.[1]) === day;
    const upToToday = isValidDateOnly(date) && date <= today;
    return named && !upToToday ? { ...item, date: latestDayOfMonth(day, today) } : item;
  };
  return {
    ...parsed,
    transactions: parsed.transactions.map(redated),
    ...(parsed.withoutAmount ? { withoutAmount: parsed.withoutAmount.map(redated) } : {}),
  };
}

/**
 * «аренда 1,5 млн» answered 1,5 (#506): an amount in сум that is no amount of the phrase but is the number of one of
 * its amounts with «к», «тыс» or «млн», without that word, is that amount. `none` when the phrase has no such amount
 * or writes this number as an amount itself («кофе 25к и обед 25»); `several` when it writes it before two different
 * words («аренда 1,5 млн и кофе 1,5к»): which one is meant is not known, so the amount stays, to check.
 */
function phraseAmountOf(record: ParsedTransaction, amounts: TextAmount[]): number | 'none' | 'several' {
  const amount = Math.abs(record.amount);
  if (record.currency === 'USD' || amounts.some(({ value }) => value === amount)) return 'none';
  // None of them is the amount itself, so each has its word
  const values = [...new Set(amounts.filter(({ written }) => written === amount).map(({ value }) => value))];
  if (values.length === 0) return 'none';
  return values.length === 1 ? values[0] : 'several';
}

/** What the phrase says of its money, read once for every record of the answer. */
interface Phrase {
  amounts: TextAmount[];
  /** «сум», «сўм», «сумов», «uzs» anywhere in the phrase (#514, #520). */
  sum: boolean;
  /** «$», «usd», «доллар», «бакс» anywhere in the phrase, as the writer reads them (FT-103). */
  dollar: boolean;
  /** One item in the answer: the writer then takes «$» of the phrase as this record's currency (FT-103). */
  single: boolean;
  /** Dollars named only by the adjective: «долларовой картой», «долларовыми купюрами» (#546). */
  adjectiveDollarsOnly: boolean;
  text: string;
}

/** A record in сум whose bare number under a thousand the writer reads as thousands: «кофе 45» is 45 000 (FT-185). */
function readAsThousands(record: ParsedTransaction, text: string): boolean {
  const type = record.type === 'income' ? 'income' : 'expense';
  return expandShortenedThousands(Math.abs(record.amount), text, 'UZS', type) !== Math.abs(record.amount);
}

/**
 * The phrase writes this amount, and every time it does, with this mark. The amount is matched both by the value and by
 * the number as written (#520): «25 USD» for «кофе 25к сум» is the coffee's «25», in сум.
 */
function markedOnly(amount: number, amounts: TextAmount[], marked: (written: TextAmount) => boolean): boolean {
  const same = amounts.filter(({ value, written }) => value === amount || written === amount);
  return same.length > 0 && same.every(marked);
}

/**
 * The record's currency is not the one the phrase names (#514), so the record is to check; its currency stays — which
 * one is right, the person says. Dollars are to check when the phrase says «сум» and names no dollar, or writes this
 * amount only in сум («кофе 25000 сум и подписка 9.99$» with the coffee in dollars). Сум are to check when the phrase
 * writes this amount only in dollars, among several items: with one item, the writer makes it dollars itself (FT-103).
 * Matched by the amount, not the whole phrase, so «кофе 25к и подписка 9.99$» answered right flags neither. A record
 * written in dollars when the phrase names dollars only by the adjective — «долларовой картой» — is to check (#546).
 */
function currencyAgainstPhrase(record: ParsedTransaction, phrase: Phrase): boolean {
  const amount = Math.abs(record.amount);
  const writtenInDollars = record.currency === 'USD' || (phrase.single && phrase.dollar);
  // «такси 30к долларовой картой» answered in dollars: the adjective names a card, not what the amount is in (#546)
  if (writtenInDollars && phrase.adjectiveDollarsOnly) return true;
  // «такси 30 долларовой картой» in сум: 30 $ or 30 000 сум, which the writer makes of a bare 30 — the person says (#546)
  if (!writtenInDollars && phrase.adjectiveDollarsOnly && readAsThousands(record, phrase.text)) return true;
  if (record.currency === 'USD') {
    return (phrase.sum && !phrase.dollar) || markedOnly(amount, phrase.amounts, a => a.sumMarked);
  }
  return !phrase.single && markedOnly(amount, phrase.amounts, a => a.dollarMarked);
}

/** The bare-number rule the AI applies to a dollar phrase as if it were сум: «5 dollarga» answered 5000 (#541). */
const THOUSANDS = 1000;

/**
 * A record in dollars — by the answer, or by the phrase's dollar when it is the only item (FT-103) — whose amount the
 * phrase does not write (#541): «кофе 5 dollarga» answered 5000 UZS would be written 5000 USD. The amount that is one
 * of the phrase's dollar numbers times a thousand is that number; any other is kept. Either way the record is to
 * check — but a dollar amount of the answer that is no number of the phrase is kept unflagged, as before: «2 билета по
 * 50$» is 100 USD. `none` when there is nothing to check.
 */
function dollarAmountOf(record: ParsedTransaction, phrase: Phrase): number | 'unwritten' | 'none' {
  const amount = Math.abs(record.amount);
  const answeredDollars = record.currency === 'USD';
  if (!answeredDollars && !(phrase.single && phrase.dollar)) return 'none';
  if (phrase.amounts.some(({ value, written }) => value === amount || written === amount)) return 'none';
  const thousandfold = [...new Set(
    phrase.amounts.filter(({ dollarMarked, value }) => dollarMarked && value * THOUSANDS === amount).map(({ value }) => value)
  )];
  if (thousandfold.length === 1) return thousandfold[0];
  return answeredDollars ? 'none' : 'unwritten';
}

/** What was wrong with a record of the answer; only the kinds go to the log, never the values (#269). */
type Problem = 'negative_amount' | 'amount' | 'date' | 'type' | 'currency';

function checkedRecord(record: ParsedTransaction, today: string, phrase: Phrase, problems: Problem[]): ParsedTransaction {
  const day = aiAnswerDay(record.date, today);
  const negative = record.amount < 0;
  const sumAmount = phraseAmountOf(record, phrase.amounts);
  const phraseAmount = sumAmount === 'none' ? dollarAmountOf(record, phrase) : sumAmount;
  const foreignType = record.type !== 'income' && record.type !== 'expense';
  const currency = currencyAgainstPhrase(record, phrase);
  // An ISO time is its day (`aiAnswerDay`), nothing to check
  if (!negative && phraseAmount === 'none' && !day.doubtful && !foreignType && !currency) {
    return day.date === record.date ? record : { ...record, date: day.date };
  }
  if (negative) problems.push('negative_amount');
  if (phraseAmount !== 'none') problems.push('amount');
  if (day.doubtful) problems.push('date');
  if (foreignType) problems.push('type');
  if (currency) problems.push('currency');
  return {
    ...record,
    amount: typeof phraseAmount === 'number' ? phraseAmount : Math.abs(record.amount),
    type: foreignType ? 'expense' : record.type,
    date: day.date,
    needsReview: true,
  };
}

function checkedItem(item: ItemWithoutAmount, today: string, problems: Problem[]): ItemWithoutAmount {
  const foreignType = item.type !== 'income' && item.type !== 'expense';
  // An item asked before FT-182 has no date: the answer's day writes it, nothing to check
  const day = item.date === undefined ? null : aiAnswerDay(item.date, today);
  if (!foreignType && !day?.doubtful) return !day || day.date === item.date ? item : { ...item, date: day.date };
  if (day?.doubtful) problems.push('date');
  if (foreignType) problems.push('type');
  return {
    ...item,
    type: foreignType ? 'expense' : item.type,
    ...(day ? { date: day.date } : {}),
    needsReview: true,
  };
}

/**
 * The AI's answer, checked before anything is written (#300): a negative amount is its modulus, a date that is no
 * real day up to the day of input is that day, a type outside «income»/«expense» is an expense — each to check
 * («Нужно проверить»), never dropped. The amount as a number is the parser's (`aiAnswerMoney`): only it sees the
 * string the model sent; an amount that is the phrase's «1,5 млн» without its «млн» is the phrase's, to check (#506).
 * A currency the phrase does not name for the record is to check (#514). A day of the month the phrase names («25го») is
 * read from the phrase first. An amount a dollar record has that the phrase does not write is to check (#541).
 * Checking an answer twice changes nothing.
 */
export function checkAiAnswer(answer: AnalysisResult, text: string, today: string): AnalysisResult {
  const parsed = datedByNamedDay(answer, text, today);
  const phrase: Phrase = {
    amounts: readTextAmounts(text),
    sum: namesSum(text),
    dollar: detectPaymentHints(text).currency === 'USD',
    single: parsed.transactions.length + (parsed.withoutAmount?.length ?? 0) === 1,
    adjectiveDollarsOnly: namesDollarsByAdjectiveOnly(text),
    text,
  };
  const problems: Problem[] = [];
  const transactions = parsed.transactions.map(record => checkedRecord(record, today, phrase, problems));
  const withoutAmount = parsed.withoutAmount?.map(item => checkedItem(item, today, problems));
  if (problems.length > 0) {
    const count = (kind: Problem) => problems.filter(problem => problem === kind).length;
    logger.warn('The AI answer was corrected before writing', {
      negativeAmount: count('negative_amount'),
      amount: count('amount'),
      date: count('date'),
      type: count('type'),
      currency: count('currency'),
    });
  }
  return { ...parsed, transactions, ...(withoutAmount ? { withoutAmount } : {}) };
}
