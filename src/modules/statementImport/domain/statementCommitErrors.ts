import { ConflictError } from '../../../shared/domain/errors/AppError';

/**
 * Why an item cannot be what an earlier commit made of its operation (#626):
 * - `taken_as_record` — a move names an operation written before as a record (an expense of the TBC statement, then
 *   the pair of the Payme export);
 * - `taken_as_move` — a record names an operation written before into a move;
 * - `in_two_moves` — the two operations of a pair went into two different moves.
 */
export type StatementConflictReason = 'taken_as_record' | 'taken_as_move' | 'in_two_moves';

const MESSAGES: Record<StatementConflictReason, string> = {
  taken_as_record: 'The operation was written before as a record, not as a move',
  taken_as_move: 'The operation was written before into a move, not as a record',
  in_two_moves: 'The operations of the pair were written before into two different moves',
};

/**
 * 409 `CONFLICT`, `context: { reason, externalId }`: the commit writes and links nothing. The client asks the user
 * to delete the earlier record or move, or leaves the operation out.
 */
export class StatementConflictError extends ConflictError {
  constructor(readonly reason: StatementConflictReason, readonly externalId: string) {
    super(MESSAGES[reason], { reason, externalId });
  }
}
