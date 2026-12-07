import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * «Магазин → категория» (roadmap №4): the user's own rule — a card payment or a statement row at this merchant goes to
 * this category. One rule per merchant of the user, keyed as payments are looked up (`merchantKey`); `merchant` is
 * the name as the user saw it.
 */
@Entity('merchant_rules')
export class MerchantRule {
  @PrimaryColumn({ name: 'user_id' })
  userId!: string;

  @PrimaryColumn({ name: 'merchant_key' })
  merchantKey!: string;

  @Column()
  merchant!: string;

  @Column({ name: 'category_id' })
  categoryId!: string;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
