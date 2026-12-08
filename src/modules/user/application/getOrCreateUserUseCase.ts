/**
 * Get or Create User Use Case
 * Creates a new user if not exists, or returns existing user
 */

import { User, CreateUserDTO } from '../domain/userEntity';
import { UserRepository } from '../domain/userRepository';
import { getMetrics } from '../../../shared/application/metrics';

export class GetOrCreateUserUseCase {
  constructor(private userRepository: UserRepository) {}

  /** Every lookup comes from the person (a request, a bot update, a capture): it marks the day as active (#895). */
  async execute(dto: CreateUserDTO): Promise<User> {
    const user = await this.userRepository.getOrCreate(dto);
    getMetrics().seen(user.id);
    return user;
  }
}
