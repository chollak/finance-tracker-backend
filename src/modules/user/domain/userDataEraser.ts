/**
 * Everything the app keeps of one person goes (#773): their records, accounts, categories, settings, the bot's
 * messages and the `users` row. Rows are found by every id the person had — the UUID and, in rows from before it,
 * the Telegram id. One transaction: all of it goes, or nothing does.
 */
export interface UserDataEraser {
  /** Deletes every row of these ids; returns how many rows went (for the log: a count, never what they held). */
  eraseAll(ids: readonly string[]): Promise<number>;
}

/** The person's own category learning on disk (#758): forgotten with the rest. */
export interface LearningForgetter {
  forget(userId: string): Promise<void>;
}
