// First: the env file is in process.env before anything below reads it (policy in loadEnvironment.ts)
import './loadEnvironment';
import { parseTelegramIds, telegramAccess } from '../../domain/access/telegramAccess';
import { shortcutCaptureAccess } from '../../domain/access/shortcutCaptureAccess';
import { aliceSkillAccess } from '../../domain/access/aliceSkillAccess';

/** A whole number from the environment, or the fallback when it is missing or not a whole number in [min, max]. */
const intFromEnv = (value: string | undefined, fallback: number, min: number, max: number): number => {
  const parsed = Number(value);
  return value !== undefined && value.trim() !== '' && Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
};
/** How much a reasoning model thinks before it answers (#694): the values the API takes for `reasoning_effort`. */
export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReasoningEffortSetting = (typeof REASONING_EFFORTS)[number];
/**
 * The effort from the environment, or `none` when it is missing or not one of the API's values. `none` read the phrase
 * set best and fastest on gpt-6-luna (#694: 31 of 34 phrases in all 3 runs, against 29 at `low` and 30 at `medium`).
 */
const reasoningEffortFromEnv = (value: string | undefined): ReasoningEffortSetting => {
  const effort = (value ?? '').trim().toLowerCase();
  return (REASONING_EFFORTS as readonly string[]).includes(effort) ? (effort as ReasoningEffortSetting) : 'none';
};
/** Above this `setTimeout` fires at once. */
const MAX_TIMER_MS = 2_147_483_647;
const allowedTelegramIds = parseTelegramIds(process.env.ALLOWED_TELEGRAM_IDS);
// The admins of `requireAdmin` (the subscription grant), by the same rule (#255). The middleware reads them per request;
// here they are only checked, so a typo stops the start instead of turning up later as a 403 for the admin
const adminTelegramIds = parseTelegramIds(process.env.ADMIN_TELEGRAM_IDS);
/** What stops the start for a list with entries that are no Telegram user ids, naming them as written. */
const notTelegramIds = (variable: string, invalid: readonly string[]): string =>
  `${variable} has entries that are not Telegram user ids: ${invalid.join(', ')}. List whole numbers separated by commas`;
// The iPhone Shortcut's token and owner (FT-155). The middleware reads them per request by the same rules; here they
// are only checked, so a wrong setting stops the start instead of turning up later as a 403 on the phone
const shortcutCapture = shortcutCaptureAccess(
  { token: process.env.SHORTCUT_CAPTURE_TOKEN, owner: process.env.SHORTCUT_CAPTURE_OWNER },
  { production: process.env.NODE_ENV === 'production', access: telegramAccess(allowedTelegramIds.ids) }
);
// The Alice skill's token (#914), checked the same way: a short token or one without an owner stops the start
const aliceSkill = aliceSkillAccess(
  { token: process.env.ALICE_SKILL_TOKEN, owner: process.env.SHORTCUT_CAPTURE_OWNER },
  { production: process.env.NODE_ENV === 'production', access: telegramAccess(allowedTelegramIds.ids) }
);

export class AppConfig {
  // Environment
  static readonly NODE_ENV = process.env.NODE_ENV || 'development';
  static readonly PORT = parseInt(process.env.PORT || '3000', 10);

  // API Keys
  static readonly OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
  static readonly TG_BOT_API_KEY = process.env.TG_BOT_API_KEY || '';
  // The bot's @username for the web login link t.me/<bot>?start=login_… (FT-128); optional — asked from Telegram when empty
  static readonly TG_BOT_USERNAME = process.env.TG_BOT_USERNAME || '';
  static readonly WEB_APP_URL = process.env.WEB_APP_URL || '';

  // Closed access (FT-153): the bot, the API and the notices only for these Telegram ids, comma-separated.
  // Empty lets everyone in outside production; production does not start without it
  static readonly ALLOWED_TELEGRAM_IDS: readonly string[] = allowedTelegramIds.ids;
  static readonly TELEGRAM_ACCESS = telegramAccess(allowedTelegramIds.ids);

  // Development settings
  // Telegram polling is enabled by default unless explicitly disabled.
  static readonly ENABLE_TELEGRAM_POLLING = process.env.ENABLE_TELEGRAM_POLLING !== 'false';
  // Launches of polling while Telegram answers 409 (another process polls the token), with a doubling delay; after
  // the last one the bot is `failed`, which in production ends the process (FT-154). A typo keeps the default
  static readonly TELEGRAM_POLLING_MAX_RETRIES = intFromEnv(process.env.TELEGRAM_POLLING_MAX_RETRIES, 5, 1, 20);
  static readonly TELEGRAM_POLLING_RETRY_BASE_MS = intFromEnv(process.env.TELEGRAM_POLLING_RETRY_BASE_MS, 5_000, 1, MAX_TIMER_MS);

  // OpenAI Configuration
  // OpenAI shut gpt-4.1-mini down on 2027-01-14 and whisper-1 on 2027-02-26: these are their replacements (#694)
  static readonly OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-6-luna';
  static readonly WHISPER_MODEL = process.env.WHISPER_MODEL || 'gpt-transcribe';
  // gpt-6-luna reasons at «medium» by default; a short phrase reads best without. Not sent to a gpt-4 model, which rejects it
  static readonly OPENAI_REASONING_EFFORT = reasoningEffortFromEnv(process.env.OPENAI_REASONING_EFFORT);
  // A request OpenAI does not answer ends here, not after the SDK's 10 minutes × 3 attempts (FT-145).
  // A phrase is read in a few seconds and a short voice too, so 20 s is a stuck request
  static readonly OPENAI_TIMEOUT_MS = intFromEnv(process.env.OPENAI_TIMEOUT_MS, 20_000, 1, MAX_TIMER_MS);
  // AI readings a day for one person (#770): phrases, voices, payment merchants, questions. 0 turns the limit off
  static readonly AI_DAILY_LIMIT = intFromEnv(process.env.AI_DAILY_LIMIT, 100, 0, 1_000_000);
  // Text only: a voice upload is not retried (the SDK would resend the stream it already read)
  static readonly OPENAI_MAX_RETRIES = intFromEnv(process.env.OPENAI_MAX_RETRIES, 1, 0, 5);

  // File Processing
  static readonly DOWNLOADS_PATH = process.env.DOWNLOADS_PATH || './downloads';

  // Free-tier limits (50 records and 10 voice inputs a month). Off unless FREE_LIMITS_ENABLED=true:
  // switched off for milestone 10 by decision Д3 (FT-091). Usage is counted either way.
  static readonly FREE_LIMITS_ENABLED = process.env.FREE_LIMITS_ENABLED === 'true';

  // Database Configuration: SQLite through TypeORM is the only path (decision Д6, FT-090).
  static readonly DATABASE_TYPE = process.env.DATABASE_TYPE || 'sqlite';

  // The web app's address for the bot's buttons. The tunnel of `npm run dev:miniapp` writes itself into WEB_APP_URL;
  // NGROK_URL, which development preferred, is gone with ngrok (#272)
  static getWebAppUrl(): string {
    return this.WEB_APP_URL;
  }

  static validate(): { isValid: boolean; errors: string[] } {
    const errors: string[] = [];

    if (!this.OPENAI_API_KEY) {
      errors.push('OPENAI_API_KEY is required');
    }

    if (this.PORT < 1 || this.PORT > 65535) {
      errors.push('PORT must be between 1 and 65535');
    }

    // A typo skipped quietly would lock the owner out, or leave an empty list that lets everyone in
    if (allowedTelegramIds.invalid.length > 0) {
      errors.push(notTelegramIds('ALLOWED_TELEGRAM_IDS', allowedTelegramIds.invalid));
    } else if (this.NODE_ENV === 'production' && this.ALLOWED_TELEGRAM_IDS.length === 0) {
      errors.push(
        'ALLOWED_TELEGRAM_IDS is required in production: without it anyone who finds the bot uses it at the cost of ' +
        'the OpenAI key. List the Telegram user ids allowed in, separated by commas'
      );
    }

    // The same for the admins, everywhere: skipped quietly, a typo would leave the admin without the admin routes
    if (adminTelegramIds.invalid.length > 0) {
      errors.push(notTelegramIds('ADMIN_TELEGRAM_IDS', adminTelegramIds.invalid));
    }

    // Polling on without a token left the bot `disabled` and /api/health at 200: in production the live instance went
    // on without a word from the bot (FT-167). Running it without the bot is a choice: ENABLE_TELEGRAM_POLLING=false
    if (this.NODE_ENV === 'production' && this.ENABLE_TELEGRAM_POLLING && !this.TG_BOT_API_KEY.trim()) {
      errors.push(
        'TG_BOT_API_KEY is required in production while Telegram polling is on: without it the bot is silent and ' +
        'the health check still says 200. Set the bot token, or ENABLE_TELEGRAM_POLLING=false to run without the bot'
      );
    }

    // A Shortcut token that is short or bound to nobody — or to someone without access — is a mistake, not a choice:
    // leaving both unset is how production goes without the Shortcut
    errors.push(...shortcutCapture.problems);
    errors.push(...aliceSkill.problems);

    // Validate database configuration
    if (this.DATABASE_TYPE !== 'sqlite') {
      errors.push(
        `DATABASE_TYPE=${this.DATABASE_TYPE} is not supported: the app uses SQLite through TypeORM only ` +
        '(Supabase repositories were removed in FT-090). Remove DATABASE_TYPE or set it to sqlite'
      );
    }

    return {
      isValid: errors.length === 0,
      errors
    };
  }
}
