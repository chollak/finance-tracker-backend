import type { Telegram } from 'telegraf';
import { parseTelegramIds } from '../../../shared/domain/access/telegramAccess';
import { createLogger, LogCategory, setErrorSink } from '../../../shared/infrastructure/logging';
import { AdminAlerts } from '../../../shared/infrastructure/logging/adminAlerts';
import { getMetrics } from '../../../shared/application/metrics';

const logger = createLogger(LogCategory.TELEGRAM);

export const ADMIN_ALERTS_SINK = 'adminAlerts';

/**
 * Errors of the journal as Telegram messages to ADMIN_TELEGRAM_IDS (#702). Off with ADMIN_ALERTS=off, without admins,
 * and under Jest. A message that did not go is a warning in the journal — a warning raises no alert, so a dead chat is
 * no loop. Returns the alerts, or null when they are off.
 */
export function startAdminAlerts(
  telegram: Pick<Telegram, 'sendMessage'>,
  env: NodeJS.ProcessEnv = process.env
): AdminAlerts | null {
  const admins = parseTelegramIds(env.ADMIN_TELEGRAM_IDS).ids;
  if (env.ADMIN_ALERTS === 'off' || env.NODE_ENV === 'test' || admins.length === 0) {
    setErrorSink(ADMIN_ALERTS_SINK, null);
    return null;
  }
  const alerts = new AdminAlerts({
    send: async text => {
      for (const chat of admins) {
        await telegram.sendMessage(chat, text, { link_preview_options: { is_disabled: true } });
      }
      getMetrics().count('alerts.sent');
    },
    onSendFailed: error =>
      logger.warn('Admin alert not sent', { reason: error instanceof Error ? error.message : String(error) }),
  });
  setErrorSink(ADMIN_ALERTS_SINK, entry => alerts.notify(entry));
  logger.info('Admin alerts on', { admins: admins.length });
  return alerts;
}
