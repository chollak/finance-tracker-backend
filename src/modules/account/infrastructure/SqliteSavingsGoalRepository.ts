import { DataSource, Repository } from 'typeorm';
import { AppDataSource } from '../../../shared/infrastructure/database/database.config';
import { SavingsGoal as SavingsGoalEntity } from '../../../shared/infrastructure/database/entities/SavingsGoal';
import { SavingsGoal, SavingsGoalRepository } from '../domain/savingsGoal';

export class SqliteSavingsGoalRepository implements SavingsGoalRepository {
  /** The data source is asked on each call: the module is made before the app's database is opened. */
  constructor(private dataSource: DataSource = AppDataSource) {}

  private get repository(): Repository<SavingsGoalEntity> {
    return this.dataSource.getRepository(SavingsGoalEntity);
  }

  async findByUserId(userId: string): Promise<SavingsGoal[]> {
    const entities = await this.repository.find({ where: { userId }, order: { sortOrder: 'ASC', createdAt: 'ASC' } });
    return entities.map(toDomain);
  }

  async findById(id: string): Promise<SavingsGoal | null> {
    const entity = await this.repository.findOne({ where: { id } });
    return entity ? toDomain(entity) : null;
  }

  async create(goal: Omit<SavingsGoal, 'createdAt' | 'updatedAt'>): Promise<SavingsGoal> {
    return toDomain(await this.repository.save(this.repository.create(goal)));
  }

  async update(
    id: string,
    changes: Partial<Pick<SavingsGoal, 'name' | 'targetMinor' | 'accountId' | 'currency' | 'savedMinor' | 'dueOn'>>
  ): Promise<SavingsGoal> {
    if (Object.keys(changes).length > 0) await this.repository.update({ id }, changes);
    return toDomain(await this.repository.findOneOrFail({ where: { id } }));
  }

  async delete(id: string): Promise<void> {
    await this.repository.delete({ id });
  }
}

function toDomain(entity: SavingsGoalEntity): SavingsGoal {
  return {
    id: entity.id,
    userId: entity.userId,
    name: entity.name,
    targetMinor: entity.targetMinor,
    currency: entity.currency,
    accountId: entity.accountId,
    savedMinor: entity.savedMinor,
    dueOn: entity.dueOn,
    sortOrder: entity.sortOrder,
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt,
  };
}
