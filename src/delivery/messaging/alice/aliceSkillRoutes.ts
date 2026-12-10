import crypto from 'crypto';
import { Request, Response, Router } from 'express';
import { AccountsSummary } from '../../../modules/account/application/accountBook';
import { aliceSkillAccess, AliceSkillAccess } from '../../../shared/domain/access/aliceSkillAccess';
import { TelegramAccess } from '../../../shared/domain/access/telegramAccess';
import { createLogger, LogCategory } from '../../../shared/infrastructure/logging';
import { asyncHandler } from '../../../shared/infrastructure/utils/asyncHandler';
import { standardRateLimiter } from '../../web/express/middleware/rateLimitMiddleware';
import { balanceSpeech, Speech } from './balanceSpeech';

const logger = createLogger(LogCategory.HTTP);

/** The balances of a Telegram id, as `GET /api/accounts` gives them. */
export type BalancesOf = (telegramId: string) => Promise<AccountsSummary>;

/** Who may use the skill, read per request (tests switch the environment per case). */
export function currentAliceSkillAccess(access: TelegramAccess): AliceSkillAccess {
  return aliceSkillAccess(
    { token: process.env.ALICE_SKILL_TOKEN, owner: process.env.SHORTCUT_CAPTURE_OWNER },
    { production: process.env.NODE_ENV === 'production', access }
  );
}

function sameToken(provided: string, expected: string): boolean {
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

const HELP = 'Я называю остатки счетов из Капельки. Спросите: сколько на карте?';
const FAILED = 'Не получилось узнать баланс. Попробуйте ещё раз чуть позже.';

/** The answer of the Alice protocol 1.0: one reply, and the session ends — the skill is a question and an answer. */
function reply(res: Response, speech: Speech): void {
  res.json({ version: '1.0', response: { text: speech.text, tts: speech.tts, end_session: true } });
}

function said(text: string): Speech {
  return { text, tts: text };
}

/** What the person said: the command Alice normalised, or the words as heard. Never logged (CLAUDE.md «Логи»). */
function phraseOf(body: unknown): { phrase: string; ping: boolean } {
  const request = (body as { request?: { command?: unknown; original_utterance?: unknown } } | null)?.request;
  const command = typeof request?.command === 'string' ? request.command : '';
  const original = typeof request?.original_utterance === 'string' ? request.original_utterance : '';
  return { phrase: command || original, ping: original.trim().toLowerCase() === 'ping' };
}

const HELP_WORDS = /(помощь|помоги|что ты умеешь|что умеешь)/i;

/**
 * `POST /api/alice/:token` (#914): the webhook of the private Alice skill «Капелька». Yandex sends no header of ours, so
 * the token is the path; a wrong one, or the skill not set up, is 404 as any unknown path. It reads the balances of the
 * one owner and writes nothing. The log gets the outcome only — never the phrase, never a sum.
 */
export function createAliceSkillRoutes(balancesOf: BalancesOf, access: TelegramAccess): Router {
  const router = Router();
  router.post('/:token', standardRateLimiter, asyncHandler(async (req: Request, res: Response) => {
    const skill = currentAliceSkillAccess(access);
    if (!skill.enabled || !skill.owner || !sameToken(String(req.params.token ?? ''), skill.token)) {
      res.status(404).json({ success: false, error: 'Not found', code: 'NOT_FOUND' });
      return;
    }

    const { phrase, ping } = phraseOf(req.body);
    // Yandex checks the webhook with «ping» and wants an answer at once
    if (ping) return reply(res, said('pong'));
    if (HELP_WORDS.test(phrase)) return reply(res, said(HELP));

    try {
      const summary = await balancesOf(skill.owner);
      logger.info('Alice skill told the balances', { accounts: summary.accounts.filter(a => !a.isHidden).length });
      // The account said when the phrase names none (#916): part of its name, e.g. «TBC»
      reply(res, balanceSpeech(phrase, summary, process.env.ALICE_SKILL_ACCOUNT ?? ''));
    } catch (error) {
      logger.error('Alice skill could not read the balances', error as Error);
      reply(res, said(FAILED));
    }
  }));
  return router;
}
