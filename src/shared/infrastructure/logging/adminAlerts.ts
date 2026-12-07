import type { ErrorLogEntry } from './logger';
import { redactText } from './redact';

/** One kind of error is told at most once in this window; its repeats are counted and told with the next alert. */
export const ALERT_REPEAT_WINDOW_MS = 60 * 60 * 1000;
/** At most this many alerts in an hour, whatever their kinds: a storm of errors is not a storm of messages. */
export const ALERTS_PER_HOUR = 20;
/** Telegram takes 4096 characters; an alert is a few lines. */
const MAX_ALERT_LENGTH = 1500;

export interface AdminAlertsOptions {
  /** Sends the text to every admin; a failure is the caller's to log (as a warning: a warning raises no alert). */
  send: (text: string) => Promise<void>;
  now?: () => number;
  onSendFailed?: (error: unknown) => void;
}

interface KindState {
  lastSentAt: number;
  suppressed: number;
}

/**
 * An `error` line of the journal as a Telegram message to the admins (#702), at once — the journal is on a server
 * nobody reads by hand. What it says is what the journal already holds, masked: the category, the line's message, the
 * error's name, code and message, the first frame of our code and the request's id. Never the line's context.
 *
 * A kind of error (category + message + error name) is told once an hour; its repeats in between are counted and the
 * next alert of that kind says «ещё N раз». No more than ALERTS_PER_HOUR alerts an hour in all.
 */
export class AdminAlerts {
  private kinds = new Map<string, KindState>();
  private sentAt: number[] = [];
  private readonly now: () => number;

  constructor(private readonly options: AdminAlertsOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Takes an error line; sends an alert unless its kind was told within the hour or the hour's limit is reached. */
  notify(entry: ErrorLogEntry): boolean {
    const now = this.now();
    const kind = kindOf(entry);
    const state = this.kinds.get(kind);
    if (state && now - state.lastSentAt < ALERT_REPEAT_WINDOW_MS) {
      state.suppressed += 1;
      return false;
    }
    this.sentAt = this.sentAt.filter(at => now - at < ALERT_REPEAT_WINDOW_MS);
    if (this.sentAt.length >= ALERTS_PER_HOUR) {
      if (state) state.suppressed += 1;
      else this.kinds.set(kind, { lastSentAt: -Infinity, suppressed: 1 });
      return false;
    }

    const repeats = state?.suppressed ?? 0;
    this.kinds.set(kind, { lastSentAt: now, suppressed: 0 });
    this.sentAt.push(now);
    this.options
      .send(alertText(entry, repeats))
      .catch(error => this.options.onSendFailed?.(error));
    return true;
  }
}

function kindOf(entry: ErrorLogEntry): string {
  return [entry.category, entry.message, entry.error?.name ?? ''].join('|');
}

/** The first frame of the stack that is our code, not node_modules or Node itself; the path from `src/` or `dist/`. */
export function firstOwnFrame(stack: string | undefined): string | undefined {
  if (!stack) return undefined;
  for (const line of stack.split('\n').slice(1)) {
    const frame = line.trim();
    if (!frame.startsWith('at ') || frame.includes('node_modules') || frame.includes('node:')) continue;
    const own = frame.match(/(?:src|dist)\/[^\s)]+/);
    if (own) return own[0];
  }
  return undefined;
}

/** The alert's text: plain lines, masked again as a whole, cut to a message's size. */
export function alertText(entry: ErrorLogEntry, repeats = 0): string {
  const error = entry.error;
  const code = (error as { code?: unknown } | null | undefined)?.code;
  const lines = [
    `Kapelka: ошибка [${entry.category}]`,
    entry.message,
    error ? `${error.name}${typeof code === 'string' || typeof code === 'number' ? ` (${code})` : ''}: ${entry.errorMessage ?? ''}` : undefined,
    firstOwnFrame(error?.stack) ? `Где: ${firstOwnFrame(error?.stack)}` : undefined,
    entry.requestId ? `Запрос: ${entry.requestId}` : undefined,
    repeats > 0 ? `И ещё ${repeats} раз с прошлой тревоги` : undefined,
  ].filter((line): line is string => Boolean(line));
  const text = redactText(lines.join('\n'));
  return text.length > MAX_ALERT_LENGTH ? `${text.slice(0, MAX_ALERT_LENGTH - 1)}…` : text;
}
