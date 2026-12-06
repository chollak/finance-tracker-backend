import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/**
 * What a phrase with a client id named and did not write (#440): JSON lists of the refused (`not_written`, #299) and
 * of the named without an amount (`without_amount`, FT-123). One row per phrase of the user, only for a phrase that
 * left something out; a repeat of the phrase answers them as the first answer did.
 */
@Entity('capture_leftovers')
export class CaptureLeftover {
  @PrimaryColumn({ name: 'user_id' })
  userId!: string;

  @PrimaryColumn({ name: 'client_id' })
  clientId!: string;

  @Column('text', { name: 'not_written' })
  notWritten!: string;

  @Column('text', { name: 'without_amount' })
  withoutAmount!: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;
}
