/**
 * The longest phrase the capture path parses, in characters (#310): a text to `POST /api/quick-capture`, a text to the
 * bot, what was heard in a voice. Longer is refused whole, never cut: a cut can stop in the middle of a spending and
 * lose the rest without a word. Telegram sends up to 4096 characters; the confirmation must fit there with its records.
 */
export const MAX_CAPTURE_TEXT_LENGTH = 2000;
