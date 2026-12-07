import { DataSource, Repository } from 'typeorm';
import { AppDataSource } from '../../../shared/infrastructure/database/database.config';
import { MerchantRule as MerchantRuleEntity } from '../../../shared/infrastructure/database/entities/MerchantRule';
import { MerchantRule, MerchantRuleRepository } from '../domain/merchantRule';

export class SqliteMerchantRuleRepository implements MerchantRuleRepository {
  /** The data source is asked on each call: the module is made before the app's database is opened. */
  constructor(private dataSource: DataSource = AppDataSource) {}

  private get repository(): Repository<MerchantRuleEntity> {
    return this.dataSource.getRepository(MerchantRuleEntity);
  }

  async findByUserId(userId: string): Promise<MerchantRule[]> {
    const entities = await this.repository.find({ where: { userId }, order: { updatedAt: 'DESC', merchantKey: 'ASC' } });
    return entities.map(toDomain);
  }

  async put(rule: Omit<MerchantRule, 'updatedAt'>): Promise<MerchantRule> {
    await this.repository
      .createQueryBuilder()
      .insert()
      .values({ userId: rule.userId, merchantKey: rule.merchantKey, merchant: rule.merchant, categoryId: rule.categoryId })
      .orUpdate(['merchant', 'category_id', 'updated_at'], ['user_id', 'merchant_key'])
      .execute();
    // The upsert keeps `updated_at` of the old row on SQLite's conflict: the time of the change is written here
    await this.repository.update({ userId: rule.userId, merchantKey: rule.merchantKey }, { updatedAt: new Date() });
    const saved = await this.repository.findOneByOrFail({ userId: rule.userId, merchantKey: rule.merchantKey });
    return toDomain(saved);
  }

  async delete(userId: string, merchantKey: string): Promise<boolean> {
    const result = await this.repository.delete({ userId, merchantKey });
    return (result.affected ?? 0) > 0;
  }
}

function toDomain(entity: MerchantRuleEntity): MerchantRule {
  return {
    userId: entity.userId,
    merchantKey: entity.merchantKey,
    merchant: entity.merchant,
    categoryId: entity.categoryId,
    updatedAt: entity.updatedAt,
  };
}
