/**
 * Counters of what happens in the app (#703): how many calls, failures and milliseconds — numbers only, never what a
 * user wrote, an amount or a category of a record. Names are dotted: `openai.chat.calls`, `http.5xx`, `errors.DATABASE`.
 */
export interface MetricsRecorder {
  count(name: string, by?: number): void;
  /**
   * The person with this internal id is in the app today (#895): one mark a day, for active users and retention on the
   * owner's dashboard — counted, never shown by who.
   */
  seen(userId: string): void;
}
