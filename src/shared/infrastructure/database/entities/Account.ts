import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import { bigintNumber } from '../transformers';

/** A user's account (FT-101): cash, card or dollars. Hidden, never deleted. */
@Entity('accounts')
@Index('IDX_accounts_user', ['userId'])
@Index('IDX_accounts_user_sync', ['userId', 'syncSeq'])
export class Account {
  /** The change number of the row's last write (#480), given by a trigger; never written by the app. */
  @Column({ type: 'integer', name: 'sync_seq', default: 0, insert: false, update: false })
  syncSeq!: number;

  @PrimaryColumn()
  id!: string;

  @Column({ name: 'user_id' })
  userId!: string;

  @Column('varchar', { length: 40 })
  name!: string;

  @Column()
  kind!: string;

  @Column()
  currency!: string;

  @Column('bigint', { name: 'opening_balance_minor', default: 0, transformer: bigintNumber })
  openingBalanceMinor!: number;

  @Column('date', { name: 'opening_date' })
  openingDate!: string;

  /** The moment the first launch entered the opening balance (FT-163); null for other accounts. */
  @Column('datetime', { name: 'opening_at', nullable: true })
  openingAt!: Date | null;

  @Column({ name: 'is_hidden', default: false })
  isHidden!: boolean;

  @Column('integer', { name: 'sort_order', default: 0 })
  sortOrder!: number;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
