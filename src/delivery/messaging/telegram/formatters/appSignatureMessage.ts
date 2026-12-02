import { BotNotice } from './summaryMessage';
import { AppSignatureNotice } from '../../../../modules/notification/domain/appSignatureReminder';

/**
 * «Подпись Kapelka на iPhone истекает завтра» (#450), to the owner of the Shortcut token: the bold line says what
 * happens, the next one what to do (BotNotice.md). No buttons: the re-signing is on the Mac, not in the app.
 *
 *   Подпись Kapelka на iPhone истекает завтра в 15:15        ← bold
 *   Переподпишите сборку: подключите iPhone к маку и нажмите Run в Xcode.
 */
export function formatAppSignature(notice: AppSignatureNotice): BotNotice {
  return {
    text: `<b>Подпись Kapelka на iPhone истекает завтра в ${notice.time}</b>\n`
      + 'Переподпишите сборку: подключите iPhone к маку и нажмите Run в Xcode.',
    keyboard: [],
  };
}
