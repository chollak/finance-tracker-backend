# Adding Features

Практические гайды по добавлению новой функциональности в проект.

## Кратко (из CLAUDE.md)

> Перенесено из `CLAUDE.md` 2026-12-06, чтобы корневые инструкции агента грузились короче. Текст — как был там.

### Adding a New Use Case

1. Create use case class в `src/modules/{module}/application/`
2. Add to module's constructor и getter method
3. Create controller method в `src/modules/{module}/presentation/`
4. Add the route to the module's router next to the controller (`create…Routes()` in `src/modules/{module}/presentation/`); a new router is mounted in `buildServer` (`src/delivery/web/express/expressServer.ts`). `src/delivery/web/express/routes/` keeps only `healthRoutes.ts` and `subscriptionRoutes.ts`

See: [Adding Features Guide](../../../docs/knowledge-base/08-development/adding-features.md)

### Adding a New API Endpoint

1. Create/reuse Use Case
2. Add controller method
3. Register route
4. Test with curl/Postman

See: [Adding Features Guide](../../../docs/knowledge-base/08-development/adding-features.md)

### Changing Database Schema

1. Change the entity in `src/shared/infrastructure/database/entities/`
2. Add a migration class in `src/shared/infrastructure/database/migrations/` and list it in `migrations/index.ts`
3. Test it on a real SQLite file in a temp dir (see `tests/databaseMigrations.test.ts`): data kept, `findSchemaDrift()` empty
4. `npm run migration:show` shows pending migrations and any entity/schema drift; `npm run migration:run` applies them after a backup (the app also does this on start); `npm run migration:revert` undoes the last one after a backup

A migration that rebuilds `transactions`, `accounts`, `account_moves` or `categories` (`temporary_<table>` + `DROP TABLE` + `RENAME`) loses their change-number triggers (#480) and creates them again with `syncTriggerStatements()` in `up()` and in `down()`; without them the app does not start.

Never turn `synchronize` back on. See: [Database Guide](../../../docs/knowledge-base/08-development/database-guide.md)

### Adding a New Module

1. Create folder structure: `src/modules/{module}/{domain,application,infrastructure,presentation}/`
2. Define domain entities и repository interfaces
3. Implement use cases и services
4. Create the repository implementation (TypeORM) and a migration for its tables
5. Add module class with factory method
6. Register в `src/appModules.ts`
7. Add routes if needed

See: [Adding Features Guide](../../../docs/knowledge-base/08-development/adding-features.md)

## Добавление нового Use Case

### Шаг 1: Создать Use Case Class

**Location:** `src/modules/{module}/application/{action}UseCase.ts`

**Template** (пример условный: архива записей в коде нет с #273, решение Д7):
```typescript
// src/modules/transaction/application/archiveTransactionUseCase.ts
import { Result } from '../../../shared/domain/types/Result';
import { TransactionRepository } from '../domain/transactionRepository';

export class ArchiveTransactionUseCase {
  constructor(private repository: TransactionRepository) {}

  async execute(id: string): Promise<Result<void>> {
    try {
      const transaction = await this.repository.findById(id);

      if (!transaction) {
        return Result.failure(new Error('Transaction not found'));
      }

      // Business logic here
      await this.repository.update(id, { archived: true });

      return Result.success(undefined);
    } catch (error) {
      return Result.failure(error);
    }
  }
}
```

### Шаг 2: Добавить в Module

**Location:** `src/modules/{module}/{module}Module.ts`

```typescript
export class TransactionModule {
  private archiveTransactionUseCase: ArchiveTransactionUseCase;

  constructor() {
    // ... existing use cases
    this.archiveTransactionUseCase = new ArchiveTransactionUseCase(this.repository);
  }

  getArchiveTransactionUseCase() {
    return this.archiveTransactionUseCase;
  }
}
```

### Шаг 3: Создать Controller Method

**Location:** `src/modules/{module}/presentation/{module}Controller.ts`

```typescript
export function archiveTransaction(
  archiveUseCase: ArchiveTransactionUseCase
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
const result = await archiveUseCase.execute(id);

      if (result.success) {
        return handleControllerSuccess(null, res, 200, 'Transaction archived');
      } else {
        return handleControllerError(result.error, res);
      }
    } catch (error) {
      next(error);
    }
  };
}
```

### Шаг 4: Добавить Route

**Location:** роутер модуля — `create{Module}Routes()` рядом с контроллером в `src/modules/{module}/presentation/`
(например, `createCategoryRoutes` в `categoryController.ts`, `createTransactionRouter` в
`presentation/controllers/transactionController.ts`); подключается в `buildServer`
(`src/delivery/web/express/expressServer.ts`) под `/api`. В `src/delivery/web/express/routes/` остались только
`healthRoutes.ts` и `subscriptionRoutes.ts`.

```typescript
router.put('/:id/archive', archiveTransaction(
  transactionModule.getArchiveTransactionUseCase()
));
```

---

## Добавление нового API Endpoint

### Полный пример: DELETE /api/transactions/:id/permanently

#### 1. Use Case (если нужен новый)
```typescript
// src/modules/transaction/application/permanentlyDeleteTransactionUseCase.ts
export class PermanentlyDeleteTransactionUseCase {
  async execute(id: string): Promise<Result<void>> {
    // Business logic
  }
}
```

#### 2. Controller
```typescript
// src/modules/transaction/presentation/transactionController.ts
export function permanentlyDeleteTransaction(useCase: PermanentlyDeleteTransactionUseCase) {
  return async (req, res, next) => {
    // Implementation
  };
}
```

#### 3. Route
```typescript
// src/modules/transaction/presentation/controllers/transactionController.ts — createTransactionRouter()
router.delete('/:id/permanently', permanentlyDeleteTransaction(
  transactionModule.getPermanentlyDeleteTransactionUseCase()
));
```

#### 4. Схема API (#785)
Ответ маршрута описать в [`docs/api/openapi.yaml`](../../api/openapi.yaml) (объекты закрыты: `additionalProperties: false`)
и выполнить `npm run api:types` — Mini App берёт типы ответа из `webapp/src/shared/api/schema.ts` (`ApiSchema<'Имя'>`),
своих копий не держит. Тест маршрута через `startTestServer`/`listenOnLoopback` сам сверит ответ со схемой; поменял
ответ без схемы — тест красный, схему без `api:types` — красный `check:api`.

#### 5. Test
```bash
curl -X DELETE http://localhost:3000/api/transactions/123/permanently
```

---

## Добавление нового Module

### Пример: NotificationModule

#### 1. Создать структуру

```bash
mkdir -p src/modules/notification/{domain,application,infrastructure,presentation}
```

#### 2. Domain Layer

**Entity:**
```typescript
// src/modules/notification/domain/notificationEntity.ts
export interface NotificationEntity {
  id: string;
  userId: string;
  title: string;
  message: string;
  type: 'info' | 'warning' | 'alert';
  read: boolean;
  createdAt: Date;
}
```

**Repository Interface:**
```typescript
// src/modules/notification/domain/notificationRepository.ts
export interface NotificationRepository {
  create(data: CreateNotificationData): Promise<NotificationEntity>;
  getByUserId(userId: string): Promise<NotificationEntity[]>;
  markAsRead(id: string): Promise<void>;
}
```

#### 3. Application Layer

**Use Case:**
```typescript
// src/modules/notification/application/createNotificationUseCase.ts
export class CreateNotificationUseCase {
  constructor(private repository: NotificationRepository) {}

  async execute(data: CreateNotificationData): Promise<Result<NotificationEntity>> {
    // Implementation
  }
}
```

#### 4. Infrastructure Layer

**Repository Implementation:**
```typescript
// src/modules/notification/infrastructure/SqliteNotificationRepository.ts
export class SqliteNotificationRepository implements NotificationRepository {
  // Implementation
}
```

#### 5. Module Class

```typescript
// src/modules/notification/notificationModule.ts
export class NotificationModule {
  private repository: NotificationRepository;
  private createUseCase: CreateNotificationUseCase;

  constructor() {
    this.repository = new SqliteNotificationRepository();
    this.createUseCase = new CreateNotificationUseCase(this.repository);
  }

  static create(): NotificationModule {
    return new NotificationModule();
  }

  getCreateNotificationUseCase() {
    return this.createUseCase;
  }
}
```

#### 6. Добавить в appModules.ts

```typescript
// src/appModules.ts
import { NotificationModule } from './modules/notification/notificationModule';

export function createModules() {
  const transactionModule = TransactionModule.create();
  const accountModule = AccountModule.create();
  const notificationModule = NotificationModule.create(); // ← New

  return {
    transactionModule,
    accountModule,
    notificationModule // ← New
  };
}
```

#### 7. Presentation Layer

**Controller + Routes** (пример условный: у настоящего `NotificationModule` маршрутов нет, его планировщики работают в
процессе бота):
```typescript
// src/modules/notification/presentation/notificationController.ts — controller и createNotificationRoutes()
```

#### 8. Register Routes

```typescript
// src/delivery/web/express/expressServer.ts, buildServer(): роутер уже под /api
router.use('/notifications', createNotificationRoutes(notificationModule, userModule));
```

---

## Добавление нового Database Table

### Example: notifications table

#### 1. Create Entity (TypeORM)

```typescript
// src/shared/infrastructure/database/entities/Notification.ts
import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

@Entity('notifications')
export class Notification {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column()
  userId!: string;

  @Column()
  title!: string;

  @Column('text')
  message!: string;

  @Column({ default: false })
  read!: boolean;

  @CreateDateColumn()
  createdAt!: Date;
}
```

#### 2. Update database.config.ts

```typescript
// src/shared/infrastructure/database/database.config.ts
import { Notification } from './entities/Notification';

export const AppDataSource = new DataSource({
  entities: [Transaction, Account, Notification], // ← Add here
  // ...
});
```

#### 3. Migration

`synchronize` выключен (FT-090): таблица появится только из миграции.

1. Класс в `src/shared/infrastructure/database/migrations/<timestamp>-AddNotifications.ts` с `up()`
   (и `down()`, если откат безопасен). SQL можно взять из `npm run migration:show` — он печатает, что
   понадобилось бы для новой сущности.
2. Добавить класс в `MIGRATIONS` в `migrations/index.ts`.
3. Тест на настоящем SQLite во временной папке, как в `tests/databaseMigrations.test.ts`.

При запуске приложение применит миграцию само, сделав копию базы в `data/backups/`. Подробнее —
[Database Guide](database-guide.md).

---

## Best Practices

### Use Cases
- ✅ Один use case = одна бизнес-операция
- ✅ Возвращать `Result<T>` для type-safe error handling
- ✅ Dependency injection через конструктор
- ❌ НЕ делать HTTP calls напрямую

### Controllers
- ✅ Только валидация и маршрутизация
- ✅ Delegate бизнес-логику к use cases
- ✅ Использовать `handleControllerSuccess` / `handleControllerError`
- ❌ НЕ писать бизнес-логику в контроллерах

### Modules
- ✅ Self-contained с четкими boundaries
- ✅ Explicit dependencies через конструктор
- ✅ Factory method `create()` для инициализации
- ❌ НЕ создавать circular dependencies

### Testing
```typescript
// tests/createNotification.test.ts
describe('CreateNotificationUseCase', () => {
  it('should create notification successfully', async () => {
    const mockRepository = {
      create: jest.fn().mockResolvedValue({ id: '123', ... })
    };

    const useCase = new CreateNotificationUseCase(mockRepository as any);
    const result = await useCase.execute(data);

    expect(result.success).toBe(true);
    expect(mockRepository.create).toHaveBeenCalledWith(data);
  });
});
```

---

## Common Patterns

### Cross-Module Communication
```typescript
// AuditModule reads records through its AuditSources port, wired in createModules()
const auditModule = AuditModule.create({
  recordsBetween: (userId, from, to) =>
    transactionModule.getRepository().getByUserIdAndDateRange(userId, from, to), // ← Use getter; days YYYY-MM-DD
  firstRecordDate: userId => transactionModule.getRepository().findFirstRecordDate(userId),
  categories: userId => categoryModule.getCatalog().listForUser(userId),
  usdRateMinor: (userId, records) => periodTotals.usdRateFor(userId, records),
});
```

### Repository Factory Usage
```typescript
// Automatic selection based on DATABASE_TYPE
this.repository = RepositoryFactory.createTransactionRepository();
```

### Error Handling
```typescript
// Use ErrorFactory for consistent errors
throw ErrorFactory.validation('Invalid amount', { field: 'amount' });
throw ErrorFactory.notFound('Transaction', id);
```

---

## См. также

- [Architecture Patterns](../01-architecture/patterns.md) - Design patterns
- [Modules](../01-architecture/modules.md) - Module system
- [Quick Start](quick-start.md) - Development setup
