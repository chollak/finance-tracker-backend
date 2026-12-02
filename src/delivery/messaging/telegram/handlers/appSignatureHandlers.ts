import { Telegram } from 'telegraf';
import { formatAppSignature } from '../formatters/appSignatureMessage';
import { sendOrNotSent } from '../utils/notSent';
import { AppSignatureSender } from '../../../../modules/notification/application/appSignatureNotifier';

/**
 * The reminder the day before the iOS build's signature ends, sent by the scheduler (#450) into the owner's private chat
 * with the bot. Telegram's refusal is thrown to the scheduler; a request that never left the machine is thrown as
 * NoticeNotSentError, so the scheduler tries again (FT-144).
 */
export function appSignatureSender(telegram: Pick<Telegram, 'sendMessage'>): AppSignatureSender {
  return {
    async send(recipient, notice) {
      const drawn = formatAppSignature(notice);
      const message = await sendOrNotSent(() => telegram.sendMessage(recipient.telegramId, drawn.text, { parse_mode: 'HTML' }));
      return { chatId: String(message.chat.id), messageId: message.message_id };
    },
  };
}
