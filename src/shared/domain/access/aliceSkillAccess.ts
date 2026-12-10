import { TelegramAccess, telegramIdOf } from './telegramAccess';

/** A production token of the Alice skill is at least this long: it is the only proof the webhook has (#914). */
export const MIN_ALICE_SKILL_TOKEN_LENGTH = 32;

/**
 * The private Alice skill (#914): Yandex calls `POST /api/alice/<ALICE_SKILL_TOKEN>` and the skill reads the balances of
 * one person — the owner of the iOS app's token, SHORTCUT_CAPTURE_OWNER. Yandex sends no header of ours, so the token
 * stands in the path; it is a token of its own, never the iOS one, since the iOS token writes records.
 */
export interface AliceSkillAccess {
  /** The token, trimmed; '' when not set. */
  readonly token: string;
  /** The Telegram id whose balances the skill tells; null when not set. */
  readonly owner: string | null;
  /** Whether the webhook answers: a token, an owner with access, no problems. Otherwise it is 404. */
  readonly enabled: boolean;
  /** What is wrong with the setting; in production the start fails on any of them (AppConfig.validate). */
  readonly problems: readonly string[];
}

interface AliceSkillEnv {
  token?: string;
  owner?: string;
}

interface AliceSkillContext {
  production: boolean;
  access: TelegramAccess;
}

export function aliceSkillAccess(env: AliceSkillEnv, context: AliceSkillContext): AliceSkillAccess {
  const token = (env.token ?? '').trim();
  const owner = telegramIdOf(env.owner ?? '');
  const problems: string[] = [];
  if (token && context.production) {
    if (token.length < MIN_ALICE_SKILL_TOKEN_LENGTH) {
      problems.push(
        `ALICE_SKILL_TOKEN is shorter than ${MIN_ALICE_SKILL_TOKEN_LENGTH} characters in production. ` +
        'Make a random one, for example with `openssl rand -hex 32`'
      );
    }
    if (owner === null) {
      problems.push('ALICE_SKILL_TOKEN is set without SHORTCUT_CAPTURE_OWNER: the skill tells the balances of that owner only');
    }
  }
  const enabled = token !== '' && owner !== null && context.access.allows(owner) && problems.length === 0;
  return { token, owner, enabled, problems };
}
