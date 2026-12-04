import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * An operation of a bank statement and what it was written as (#626): a record or a move. One row per operation of
 * the user (`external_id`, `tbc:…` / `payme:…`): the same statement committed again, or loaded again, finds it here
 * and writes nothing twice. Both operations of a transfer between own cards point to the one move.
 */
@Entity('statement_imports')
@Index('IDX_statement_imports_target', ['targetId'])
export class StatementImport {
  @PrimaryColumn({ name: 'user_id' })
  userId!: string;

  @PrimaryColumn({ name: 'external_id' })
  externalId!: string;

  /** `record` — `transactions.id`; `move` — `account_moves.id`. */
  @Column()
  kind!: string;

  @Column({ name: 'target_id' })
  targetId!: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}
