import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * A row of `transactions`, `accounts`, `account_moves` or `categories` removed for good (#480): the delete trigger
 * writes it with the change number of the removal, so the iOS app learns the row is gone. Kept 90 days; the start
 * removes older ones and raises `sync_counter.purged_seq`. The app only reads and purges them, never writes one.
 */
@Entity('sync_tombstones')
@Index('IDX_sync_tombstones_user_seq', ['userId', 'seq'])
export class SyncTombstone {
  @PrimaryColumn('integer')
  seq!: number;

  @Column({ name: 'user_id' })
  userId!: string;

  /** `transaction`, `account`, `move` or `category`. */
  @Column()
  entity!: string;

  @Column({ name: 'row_id' })
  rowId!: string;

  @Column('datetime', { name: 'deleted_at' })
  deletedAt!: Date;
}
