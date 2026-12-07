import { StatementOperationKind } from './statementOperation';
import { normalizeText } from './statementCells';

/**
 * The kind of a row by the words of its type and description (#624, #449 «Что известно о форматах»). The order
 * matters: «Перевод между своими картами» is a transfer between own cards before it is any «перевод», «Выдача наличных»
 * is cash before it is a payment.
 */
const KIND_WORDS: ReadonlyArray<[StatementOperationKind, RegExp]> = [
  ['own_transfer', /между своими/],
  ['deposit_transfer', /депозит/],
  ['cash_withdrawal', /наличн/],
  ['cashback', /кэшб[эе]к|кешб[эе]к|cashback/],
  ['interest', /вознагражден|процент/],
  // Payme's «Списание со счёта» / «Получение платежа на счет» (the bank's internet bank): money leaving or reaching
  // the card, most often a move between own cards — a transfer, not a purchase (a pair of them is a move)
  ['card_transfer', /номер(ом)? карты|перевод|списание со сч[её]т|получение платежа на сч[её]т/],
  // TBC's «Транзакция по карте», «Онлайн-транзакция»; Payme's «Покупка», «Оплата …»
  ['purchase', /транзакция|покупк|оплат|\bpos\b/],
];

/** The kind the words name, or null when they name none. */
export function kindOfWords(...texts: string[]): StatementOperationKind | null {
  const text = normalizeText(texts.join(' '));
  for (const [kind, words] of KIND_WORDS) {
    if (words.test(text)) return kind;
  }
  return null;
}
