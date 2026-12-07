import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import { bigintNumber } from '../transformers';

/**
 * «Цели» (roadmap №10): how much to save, by when. Saved is the balance of the goal's account (a «Копилка» of its own),
 * or, without an account, what the user put aside by hand. Not the goals of the audit (FT-131, `goals`).
 */
@Entity('savings_goals')
@Index('IDX_savings_goals_user', ['userId'])
export class SavingsGoal {
  @PrimaryColumn()
  id!: string;

  @Column({ name: 'user_id' })
  userId!: string;

  @Column()
  name!: string;

  @Column('bigint', { name: 'target_minor', transformer: bigintNumber })
  targetMinor!: number;

  @Column()
  currency!: string;

  @Column('varchar', { name: 'account_id', nullable: true })
  accountId!: string | null;

  @Column('bigint', { name: 'saved_minor', default: 0, transformer: bigintNumber })
  savedMinor!: number;

  @Column('date', { name: 'due_on', nullable: true })
  dueOn!: string | null;

  @Column('integer', { name: 'sort_order', default: 0 })
  sortOrder!: number;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
