/**
 * A JSON value from outside (a request body, the AI's answer) as text: a string as it is, a number or a boolean
 * written out, anything else — an object, an array, null — as '' rather than «[object Object]» (#854).
 */
export function scalarText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return '';
}
