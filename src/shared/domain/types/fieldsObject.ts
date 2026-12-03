/**
 * A request body of named fields: a JSON object, not an array — an array has keys too («0», «1»), and a use case
 * that lists unknown fields would answer «0 cannot be set» to one (#612).
 */
export function isFieldsObject(body: unknown): body is Record<string, unknown> {
  return typeof body === 'object' && body !== null && !Array.isArray(body);
}
