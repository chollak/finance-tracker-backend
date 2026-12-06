import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/** A user's category (FT-099). Names are unique per user and type regardless of case (`name_key`). */
@Entity('categories')
@Index('IDX_categories_user_type_name', ['userId', 'type', 'nameKey'], { unique: true })
@Index('IDX_categories_user_type_preset', ['userId', 'type', 'presetKey'], { unique: true })
@Index('IDX_categories_user_sync', ['userId', 'syncSeq'])
export class Category {
  /** The change number of the row's last write (#480), given by a trigger; never written by the app. */
  @Column({ type: 'integer', name: 'sync_seq', default: 0, insert: false, update: false })
  syncSeq!: number;

  @PrimaryColumn()
  id!: string;

  @Column({ name: 'user_id' })
  userId!: string;

  @Column()
  type!: string;

  @Column('varchar', { length: 40 })
  name!: string;

  @Column({ name: 'name_key' })
  nameKey!: string;

  @Column()
  color!: string;

  @Column({ name: 'is_hidden', default: false })
  isHidden!: boolean;

  @Column({ name: 'is_other', default: false })
  isOther!: boolean;

  @Column('integer', { name: 'sort_order', default: 0 })
  sortOrder!: number;

  @Column('varchar', { name: 'preset_key', nullable: true })
  presetKey!: string | null;

  /** The category this one sits inside; null for a top-level one (iOS «Новая категория», one level only). */
  @Column('varchar', { name: 'parent_id', nullable: true })
  parentId!: string | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
