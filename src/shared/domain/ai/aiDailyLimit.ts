import { AppError } from '../errors/AppError';
import { DEFAULT_TIME_ZONE, todayDateOnly } from '../dates/dateOnly';

/**
 * The AI reads at most this many things a day for one person (#770, decision of 2026-12-07): phrases, voices, payment
 * merchants, questions. Kept in memory: a restart starts the day's count again — enough to stop one person from
 * spending the OpenAI key, which is all it is for. 0 turns it off.
 */
export class AiDailyAllowance {
  private readonly used = new Map<string, { day: string; count: number }>();

  constructor(
    readonly limit: number,
    private readonly now: () => Date = () => new Date()
  ) {}

  /**
   * Counts one AI reading for the person; false — the day's readings are spent and this one is not counted. A reading
   * with no person (a tool, a test) is not counted.
   */
  take(userId: string | undefined): boolean {
    if (this.limit <= 0 || !userId) return true;
    const day = todayDateOnly(this.now(), DEFAULT_TIME_ZONE);
    const entry = this.used.get(userId);
    const count = entry?.day === day ? entry.count : 0;
    if (count >= this.limit) return false;
    this.used.set(userId, { day, count: count + 1 });
    // The map keeps one entry a person; a day's old entries go once in a while
    if (this.used.size > 10_000) this.forgetBefore(day);
    return true;
  }

  /** Seconds until the next day in Tashkent, when the readings come back — the `Retry-After` of a refusal. */
  secondsUntilTomorrow(): number {
    const now = this.now();
    const today = todayDateOnly(now, DEFAULT_TIME_ZONE);
    let low = 0;
    let high = 25 * 3600;
    // The first second whose Tashkent day is not today (Tashkent has no daylight saving, but no arithmetic on its offset)
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (todayDateOnly(new Date(now.getTime() + mid * 1000), DEFAULT_TIME_ZONE) === today) low = mid + 1;
      else high = mid;
    }
    return Math.max(1, low);
  }

  private forgetBefore(day: string): void {
    for (const [userId, entry] of this.used) if (entry.day !== day) this.used.delete(userId);
  }
}

/**
 * The person's AI readings for today are spent (#770): `429 AI_DAILY_LIMIT` with `Retry-After` until midnight in
 * Tashkent. The iOS queue and the Mini App wait on a 429 and keep the phrase; the bot says so in words.
 */
export class AiDailyLimitError extends AppError {
  readonly code = 'AI_DAILY_LIMIT';
  readonly statusCode = 429;

  constructor(readonly limit: number, readonly retryAfterSeconds: number) {
    super(`The AI readings for today are spent (${limit} a day)`, { limit });
  }
}
