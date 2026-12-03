/**
 * A command: «/word», maybe addressed to the bot by name («/today@KapelkaBot»), alone or before a space (#309).
 * A text that only starts with «/» («/ 25к кофе», «/кофе 25к») is a phrase, not a command. The one test for every
 * handler that tells the two apart: closing the amount question, answering it, and text capture.
 */
export const COMMAND = /^\/[A-Za-z0-9_]+(@\w+)?(\s|$)/;

/**
 * The trigger of a command handler: the name in any case — «/UNDO», «/Today» (#421). Telegraf compares a string
 * trigger case by case, and a command it missed got «Такой команды нет» after it had already closed the open question.
 */
export function commandTrigger(name: string): RegExp {
  return new RegExp(`^${name}$`, 'i');
}
