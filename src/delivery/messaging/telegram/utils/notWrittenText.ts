import { RU } from '../i18n/ru';
import { itemName, quoted } from '../formatters/recordMessage';
import { NotWrittenItem } from '../../../../modules/voiceProcessing/domain/processedTransaction';

/** One record refused for what it says: «Машина» — сумма больше 1 000 000 000, не записал. */
function refusalLine(item: NotWrittenItem): string {
  // The text the bot already has for an amount with no account in its currency
  if (item.reason === 'no_account') return RU.record.noAccountIn(item.currency ?? 'UZS');
  if (item.reason === 'own_transfer') return RU.record.ownTransfer(item.fromAccount ?? '…', item.toAccount ?? '…');
  return RU.record.notWrittenBecause[item.reason](quoted(itemName(item)));
}

/** What the phrase named and the bot did not write (#299): a line for every record refused, with its reason. */
export function notWrittenText(items: NotWrittenItem[]): string {
  return [...new Set(items.map(refusalLine))].join('\n');
}
