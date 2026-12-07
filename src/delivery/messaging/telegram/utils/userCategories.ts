import { Context } from 'telegraf';
import { BotContext } from '../types';
import { UserModule } from '../../../../modules/user/userModule';
import { resolveUserIdToUUID, UserLookupError } from '../../../../shared/application/helpers/userIdResolver';
import { createLogger, LogCategory } from '../../../../shared/infrastructure/logging';

const logger = createLogger(LogCategory.USER);

/**
 * The lookup of each update's user, kept for the update (#443): the user is looked up once — by the middleware that
 * creates them on first contact — and every handler, guard and limit check of the same update reads its result. A
 * lookup that failed stays failed for the update: the handler answers «не сохранено» at once instead of waiting on the
 * busy database again (up to five lookups, ~9 s, before). Keyed by the update's context — one per update in Telegraf.
 */
const lookups = new WeakMap<object, Promise<string>>();

async function lookUp(ctx: Context, userModule: UserModule): Promise<string> {
  const from = ctx.from;
  // No sender: the resolver refuses it as before (a ValidationError), nothing is created
  if (!from) return resolveUserIdToUUID(String(from), userModule);
  try {
    const user = await userModule.getGetOrCreateUserUseCase().execute({
      telegramId: String(from.id),
      userName: from.username,
      firstName: from.first_name,
      lastName: from.last_name,
      languageCode: from.language_code,
    });
    return user.id;
  } catch (error) {
    logger.error('Failed to look up the user of a Telegram update', error as Error);
    throw new UserLookupError();
  }
}

/**
 * Internal id of the user behind the update, created on first contact; a lookup that fails throws `UserLookupError`
 * (#315). Looked up once per update (#443).
 */
export function lookUpBotUser(ctx: Context, userModule: UserModule): Promise<string> {
  let lookup = lookups.get(ctx);
  if (!lookup) {
    lookup = lookUp(ctx, userModule);
    lookups.set(ctx, lookup);
  }
  return lookup;
}

/** Internal id of the user behind a bot update; a lookup that fails throws `UserLookupError` (#315). */
export async function botUserId(ctx: BotContext): Promise<string> {
  return lookUpBotUser(ctx, ctx.modules.userModule);
}
