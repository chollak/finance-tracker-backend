import { BotNotice } from './summaryMessage';

/**
 * «Два дня нет оплат Apple Pay» (#451), to the owner of the Shortcut token: the bold line says what happened, the next
 * one what to do (BotNotice.md). No buttons: what to check is on the iPhone, not in the app.
 *
 *   Два дня нет оплат Apple Pay                       ← bold
 *   Если платили картой — проверьте автоматизацию и подпись Kapelka на iPhone.
 */
export function formatApplePaySilence(): BotNotice {
  return {
    text: '<b>Два дня нет оплат Apple Pay</b>\nЕсли платили картой — проверьте автоматизацию и подпись Kapelka на iPhone.',
    keyboard: [],
  };
}
