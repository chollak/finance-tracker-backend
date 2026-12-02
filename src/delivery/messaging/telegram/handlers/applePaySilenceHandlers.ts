import { Telegram } from 'telegraf';
import { formatApplePaySilence } from '../formatters/applePaySilenceMessage';
import { sendOrNotSent } from '../utils/notSent';
import { ApplePaySilenceSender } from '../../../../modules/notification/application/applePaySilenceNotifier';

/**
 * «Два дня нет оплат Apple Pay» sent by the scheduler (#451) into the owner's private chat with the bot. Telegram's
 * refusal is thrown to the scheduler; a request that never left the machine is thrown as NoticeNotSentError, so the
 * scheduler tries again (FT-144).
 */
export function applePaySilenceSender(telegram: Pick<Telegram, 'sendMessage'>): ApplePaySilenceSender {
  return {
    async send(recipient) {
      const drawn = formatApplePaySilence();
      const message = await sendOrNotSent(() => telegram.sendMessage(recipient.telegramId, drawn.text, { parse_mode: 'HTML' }));
      return { chatId: String(message.chat.id), messageId: message.message_id };
    },
  };
}
