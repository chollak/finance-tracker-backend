/**
 * A command: «/word», maybe addressed to the bot by name («/today@KapelkaBot»), alone or before a space (#309).
 * A text that only starts with «/» («/ 25к кофе», «/кофе 25к») is a phrase, not a command. The one test for every
 * handler that tells the two apart: closing the amount question, answering it, and text capture.
 */
export const COMMAND = /^\/[A-Za-z0-9_]+(@\w+)?(\s|$)/;
