/**
 * Telegram refused to deliver to this chat for good (#309): 403 — the person blocked the bot, or it may not start a
 * conversation. An answer to the failure would be refused the same way, so the bot only logs it: before, a blocked
 * chat got two more tries of «Произошла ошибка» — the handler's own and `bot.catch`'s — each one a 403 in the log.
 */
export function isChatClosed(error: unknown): boolean {
  const failure = error as { response?: { error_code?: unknown } } | null | undefined;
  return failure?.response?.error_code === 403;
}
