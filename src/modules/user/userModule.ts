/**
 * User Module
 * Manages user profiles, authentication and per-user settings (FT-098)
 */

import { UserRepository } from './domain/userRepository';
import { UserSettingsRepository } from './domain/userSettingsRepository';
import { User } from './domain/userEntity';
import { UserSettings, defaultUserSettings } from './domain/userSettings';
import { AppSignatureRepository } from './domain/appSignature';
import { AccountCheck, GetUserSettingsUseCase, UpdateUserSettingsUseCase } from './application/userSettingsUseCases';
import { GetOrCreateUserUseCase } from './application/getOrCreateUserUseCase';
import { GetUserUseCase } from './application/getUserUseCase';
import { RepositoryFactory } from '../../shared/infrastructure/database/repositoryFactory';
import { LearningForgetter, UserDataEraser } from './domain/userDataEraser';
import { DeleteMyDataUseCase } from './application/deleteMyData';

/**
 * What the user module needs of the other modules (#867), given at creation: the accounts check the default account
 * setting, «Удалить мои данные» forgets what the person's corrections taught. Called during a request, when every
 * module exists, so a port may close over a module created after this one.
 */
export interface UserModulePorts {
  /** The default account setting must name a visible account in сум (FT-101, FT-149). */
  accountCheck?: AccountCheck;
  /** The person's category learning, forgotten with their data (#773). */
  learningForgetter?: LearningForgetter;
}

export class UserModule {
  private repository: UserRepository;
  private getOrCreateUserUseCase: GetOrCreateUserUseCase;
  private getUserUseCase: GetUserUseCase;
  private getUserSettingsUseCase?: GetUserSettingsUseCase;
  private updateUserSettingsUseCase?: UpdateUserSettingsUseCase;

  constructor(
    repository: UserRepository,
    private settingsRepository?: UserSettingsRepository,
    private appSignatureRepository?: AppSignatureRepository,
    private dataEraser?: UserDataEraser,
    private ports: UserModulePorts = {}
  ) {
    this.repository = repository;
    this.getOrCreateUserUseCase = new GetOrCreateUserUseCase(repository);
    this.getUserUseCase = new GetUserUseCase(repository);
    if (settingsRepository) {
      this.getUserSettingsUseCase = new GetUserSettingsUseCase(settingsRepository);
      this.updateUserSettingsUseCase = new UpdateUserSettingsUseCase(settingsRepository, ports.accountCheck);
    }
  }

  /** The app's module: every port is required here, so a missing one does not compile (#867). */
  static create(ports: Required<UserModulePorts>): UserModule {
    return new UserModule(
      RepositoryFactory.createUserRepository(),
      RepositoryFactory.createUserSettingsRepository(),
      RepositoryFactory.createAppSignatureRepository(),
      RepositoryFactory.createUserDataEraser(),
      ports
    );
  }

  // Use Cases
  getGetOrCreateUserUseCase(): GetOrCreateUserUseCase {
    return this.getOrCreateUserUseCase;
  }

  getGetUserUseCase(): GetUserUseCase {
    return this.getUserUseCase;
  }

  /** «Удалить мои данные» (#773); undefined without the eraser. */
  getDeleteMyDataUseCase(): DeleteMyDataUseCase | undefined {
    return this.dataEraser ? new DeleteMyDataUseCase(this.dataEraser, this.ports.learningForgetter) : undefined;
  }

  /** Whether a user has this id (#230): the admin grant goes only to one that exists. */
  async exists(userId: string): Promise<boolean> {
    return (await this.repository.findById(userId)) !== null;
  }

  /** The user's own USD rate (FT-102), or null when the Central Bank rate applies. */
  async ownUsdRate(userId: string): Promise<{ rateMinor: number; since: string } | null> {
    if (!this.getUserSettingsUseCase) return null;
    const result = await this.getUserSettingsUseCase.execute({ userId });
    if (!result.success || result.data.fxOwnRateMinor === null || !result.data.fxOwnSince) return null;
    return { rateMinor: result.data.fxOwnRateMinor, since: result.data.fxOwnSince };
  }

  /** Set the own USD rate, or clear it with null. The value is checked by the rates module. */
  async setOwnUsdRate(userId: string, rate: { rateMinor: number; since: string } | null): Promise<void> {
    if (!this.settingsRepository) throw new Error('UserModule was created without a settings repository');
    await this.settingsRepository.write(userId, {
      fxOwnRateMinor: rate ? rate.rateMinor : null,
      fxOwnSince: rate ? rate.since : null,
    });
  }

  /** When the user completed the first launch (FT-109), or null while it is pending. */
  async onboardedAt(userId: string): Promise<string | null> {
    if (!this.settingsRepository) throw new Error('UserModule was created without a settings repository');
    const stored = await this.settingsRepository.findByUserId(userId);
    return stored?.onboardedAt ?? null;
  }

  /** Mark the first launch done; the first-launch screen is no longer shown. */
  async markOnboarded(userId: string, at: string): Promise<void> {
    if (!this.settingsRepository) throw new Error('UserModule was created without a settings repository');
    await this.settingsRepository.write(userId, { onboardedAt: at });
  }

  /** The user's default account from settings, or null. */
  async defaultAccountId(userId: string): Promise<string | null> {
    if (!this.getUserSettingsUseCase) return null;
    const result = await this.getUserSettingsUseCase.execute({ userId });
    return result.success ? result.data.defaultAccountId : null;
  }

  /**
   * Every user with their settings — the stored ones, else the defaults (FT-098) — for the bot's daily summary
   * (FT-124): who gets it, when and on which clock.
   */
  async listUsersWithSettings(): Promise<Array<{ user: User; settings: UserSettings }>> {
    const [users, stored] = await Promise.all([
      this.repository.findAll(),
      this.settingsRepository ? this.settingsRepository.findAll() : Promise.resolve([] as UserSettings[]),
    ]);
    const byUser = new Map(stored.map(settings => [settings.userId, settings]));
    return users.map(user => ({ user, settings: byUser.get(user.id) ?? defaultUserSettings(user.id) }));
  }

  /**
   * Keep when the iOS app's signature expires, as its token's owner sent it (#450). The app sends the date with every
   * request, so the same date is not written again.
   */
  async rememberAppSignature(telegramId: string, expiresAt: Date): Promise<void> {
    if (!this.appSignatureRepository) return;
    const user = await this.getOrCreateUserUseCase.execute({ telegramId });
    const stored = await this.appSignatureRepository.find(user.id);
    const date = expiresAt.toISOString();
    if (stored?.expiresAt === date) return;
    await this.appSignatureRepository.save({ userId: user.id, expiresAt: date });
  }

  /** Every user whose iOS app sent its signature date, with the last one sent (#450): the bot reminds the day before. */
  async listAppSignatures(): Promise<Array<{ user: User; expiresAt: string }>> {
    if (!this.appSignatureRepository) return [];
    const [users, signatures] = await Promise.all([this.repository.findAll(), this.appSignatureRepository.findAll()]);
    const byUser = new Map(users.map(user => [user.id, user]));
    return signatures.flatMap(({ userId, expiresAt }) => {
      const user = byUser.get(userId);
      return user ? [{ user, expiresAt }] : [];
    });
  }

  getGetUserSettingsUseCase(): GetUserSettingsUseCase {
    if (!this.getUserSettingsUseCase) throw new Error('UserModule was created without a settings repository');
    return this.getUserSettingsUseCase;
  }

  getUpdateUserSettingsUseCase(): UpdateUserSettingsUseCase {
    if (!this.updateUserSettingsUseCase) throw new Error('UserModule was created without a settings repository');
    return this.updateUserSettingsUseCase;
  }
}
