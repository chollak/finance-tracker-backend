import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/** When the iOS app's signature expires, the last date its token's owner sent (#450); one row per user. */
@Entity('app_signatures')
export class AppSignature {
  @PrimaryColumn({ name: 'user_id' })
  userId!: string;

  @Column('datetime', { name: 'expires_at' })
  expiresAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
