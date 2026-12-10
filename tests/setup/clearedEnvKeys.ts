/**
 * The variables of the application that `tests/setup/env.ts` removes before every test file (#406). A module of its
 * own, so `tests/shellEnvStaysOutOfJest.test.ts` reads the list without running the setup a second time.
 */
export const CLEARED_ENV_KEYS: readonly string[] = [
  'ADMIN_ALERTS',
  'ADMIN_TELEGRAM_IDS',
  'ALLOWED_TELEGRAM_IDS',
  'DATABASE_TYPE',
  'DOWNLOADS_PATH',
  'ENABLE_TELEGRAM_POLLING',
  'ERROR_TRACKING_DSN',
  'FREE_LIMITS_ENABLED',
  'KAPELKA_RELEASE',
  'LOG_LEVEL',
  'LOGS_INGEST_HOST',
  'LOGS_SOURCE_TOKEN',
  'OPENAI_API_KEY',
  'OPENAI_MAX_RETRIES',
  'AI_DAILY_LIMIT',
  'OPENAI_MODEL',
  'OPENAI_REASONING_EFFORT',
  'OPENAI_TIMEOUT_MS',
  'PORT',
  'SHORTCUT_CAPTURE_OWNER',
  'SHORTCUT_CAPTURE_TOKEN',
  'ALICE_SKILL_TOKEN',
  'TELEGRAM_POLLING_MAX_RETRIES',
  'TELEGRAM_POLLING_RETRY_BASE_MS',
  'TG_BOT_API_KEY',
  'TG_BOT_USERNAME',
  'WEB_APP_URL',
  'WHISPER_MODEL',
];
