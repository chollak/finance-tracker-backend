import { DataSource, Repository } from 'typeorm';
import { AppDataSource } from '../../../../shared/infrastructure/database/database.config';
import { AppSignature as AppSignatureEntity } from '../../../../shared/infrastructure/database/entities/AppSignature';
import { AppSignature, AppSignatureRepository } from '../../domain/appSignature';

export class SqliteAppSignatureRepository implements AppSignatureRepository {
  private repository: Repository<AppSignatureEntity>;

  constructor(dataSource: DataSource = AppDataSource) {
    this.repository = dataSource.getRepository(AppSignatureEntity);
  }

  async find(userId: string): Promise<AppSignature | null> {
    const entity = await this.repository.findOne({ where: { userId } });
    return entity ? this.toDomain(entity) : null;
  }

  /** One statement, `INSERT … ON CONFLICT (user_id) DO UPDATE`: two requests at once leave one row. */
  async save(signature: AppSignature): Promise<void> {
    await this.repository
      .createQueryBuilder()
      .insert()
      .values({ userId: signature.userId, expiresAt: new Date(signature.expiresAt) })
      .orUpdate(['expires_at', 'updated_at'], ['user_id'])
      .execute();
  }

  async findAll(): Promise<AppSignature[]> {
    const entities = await this.repository.find();
    return entities.map(entity => this.toDomain(entity));
  }

  private toDomain(entity: AppSignatureEntity): AppSignature {
    return { userId: entity.userId, expiresAt: new Date(entity.expiresAt).toISOString() };
  }
}
