import { Result, ResultHelper } from '../../../shared/domain/types/Result';
import { AppError, StorageError } from '../../../shared/domain/errors/AppError';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { LearningForgetter, UserDataEraser } from '../domain/userDataEraser';

const logger = getLogger(LogCategory.USER);

export interface DeleteMyDataInput {
  /** The `users.id` (UUID). */
  userId: string;
  /** The person's Telegram id: rows from before the UUID carry it. */
  telegramId: string;
}

/**
 * «Удалить мои данные» (#773): the person deletes everything the app keeps of them — the bot's command and the Mini
 * App's «Ещё» call it after the person confirmed. Their next message starts them as a new user.
 */
export class DeleteMyDataUseCase {
  constructor(
    private readonly eraser: UserDataEraser,
    private readonly learning?: LearningForgetter
  ) {}

  async execute(input: DeleteMyDataInput): Promise<Result<{ deletedRows: number }>> {
    const ids = [...new Set([input.userId, input.telegramId].map((id) => id.trim()).filter(Boolean))];
    try {
      const deletedRows = await this.eraser.eraseAll(ids);
      if (this.learning) for (const id of ids) await this.learning.forget(id);
      logger.info('A user deleted their data', { deletedRows });
      return ResultHelper.success({ deletedRows });
    } catch (error) {
      if (error instanceof AppError) return ResultHelper.failure(error);
      logger.error('Failed to delete a user\'s data', error as Error);
      return ResultHelper.failure(new StorageError('Failed to delete the data, try again'));
    }
  }
}
