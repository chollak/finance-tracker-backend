/**
 * Telegram refuses an edit that leaves the message as it is — a double tap, a stale keyboard pressed again — with 400
 * «message is not modified». The message already shows what the press asked for: that refusal is not a failure (#277,
 * #402).
 */
export function isNotModified(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /message is not modified/i.test(text);
}

/** Runs an edit of a bot message; «message is not modified» is done, any other refusal is thrown. */
export async function editUnlessSame(edit: () => Promise<unknown>): Promise<void> {
  try {
    await edit();
  } catch (error) {
    if (!isNotModified(error)) throw error;
  }
}
