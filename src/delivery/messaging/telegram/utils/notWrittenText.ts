import { RU } from '../i18n/ru';
import { itemName, quoted } from '../formatters/recordMessage';
import { NotWrittenItem } from '../../../../modules/voiceProcessing/domain/processedTransaction';

/**
 * One record refused for what it says: «Машина» — сумма больше 1 000 000 000, не записал. `not_saved` — a phrase saved
 * in part — is no longer sent since a phrase is written by one statement (#608); a server older than that is read as
 * a refusal: the phrase was not written whole, and «Отправить ещё раз» is for a phrase with nothing written (#609).
 */
function refusalLine(item: NotWrittenItem): string {
  // The text the bot already has for an amount with no account in its currency
  if (item.reason === 'no_account') return RU.record.noAccountIn(item.currency ?? 'UZS');
  const reason = item.reason === 'not_saved' ? 'refused' : item.reason;
  return RU.record.notWrittenBecause[reason](quoted(itemName(item)));
}

/** What the phrase named and the bot did not write (#299): a line for every record refused, with its reason. */
export function notWrittenText(items: NotWrittenItem[]): string {
  return [...new Set(items.map(refusalLine))].join('\n');
}
