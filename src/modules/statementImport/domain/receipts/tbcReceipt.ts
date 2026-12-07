import { kindOfWords } from '../operationKind';
import { parseLocalDateTime } from '../statementCells';
import { cardOfText, ReceiptDocument, sumsOfText, valueAfter } from './receiptDocument';
import { ReceiptCard, ReceiptRule } from './receiptRule';

/**
 * TBC's receipt (#648), a PDF with a text layer: «Квитанция», «№ TBC<digits>UZ», «Детали транзакции», «Сумма
 * транзакции» and «Фактическая сумма» «1234.56 UZS», «Тип транзакции» (the words of the statement's TransactionType),
 * «Статус Завершено», the blocks «Отправитель» and «Получатель» («Имя», «Карта 999999******9999», «Счёт», «Банк»),
 * «Создание платежного поручения:» — when the receipt was made, not read — and «Дата/Время транзакции:»
 * «YYYY-MM-DD HH:MM:SS», local time. The phone puts the two blocks side by side, one row for both («Имя …\tИмя …»); a
 * text of one piece per line gives the sender's block, then the recipient's — both are read (`partiesOf`).
 *
 * The amount is «Фактическая сумма» — what left the card, in its currency, as the statement writes it; «Сумма
 * транзакции» is in the currency of a purchase.
 */
const RECEIPT_NUMBER = /№\s*(tbc\d+uz)(?![a-z0-9])/i;

export const tbcReceipt: ReceiptRule = {
  bank: 'tbc',

  recognizes: doc => RECEIPT_NUMBER.test(doc.text) || (/^фактическая сумма /m.test(doc.text) && /^детали транзакции$/m.test(doc.text)),

  mentions: doc => /\btbc\b/.test(doc.text),

  read: doc => {
    const time = valueAfter(doc, [/дата\s*\/\s*время транзакции/, /дата и время транзакции/]);
    const occurredAt = time === null ? null : parseLocalDateTime(time, false);
    const amountMinor = sumsAfter(doc, [/фактическая сумма/]);
    const parties = partiesOf(doc);
    const from = cardOf(parties.from);
    const to = cardOf(parties.to);
    if (occurredAt === null || from === null || amountMinor === null || amountMinor <= 0) return 'incomplete';
    const kind = kindOfWords(valueAfter(doc, [/тип транзакции/]) ?? '');
    // A type the words do not name, with the recipient's card: a transfer, as the other banks' receipts
    const transfer = kind === 'own_transfer' || (to !== null && kind !== 'purchase');
    return {
      bank: 'tbc',
      receiptId: RECEIPT_NUMBER.exec(doc.lines.join('\n'))?.[1] ?? null,
      kind: kind === 'own_transfer' ? 'own_transfer' : transfer ? 'transfer' : 'payment',
      occurredAt,
      amountMinor,
      totalMinor: null,
      from,
      to: transfer ? to : null,
      // A transfer without the recipient's card still names them: its debit is «to <name>» (#647)
      merchant: transfer ? (to === null ? parties.to.name ?? '' : '') : parties.to.name || parties.to.bank || '',
      statusLabel: valueAfter(doc, [/статус/]) ?? '',
      rawKey: [],
    };
  },
};

/** An amount after the label in sums; null when the receipt writes it in another currency — an operation is in sums. */
function sumsAfter(doc: ReceiptDocument, labels: readonly RegExp[]): number | null {
  const value = valueAfter(doc, labels);
  return value === null ? null : sumsOfText(value);
}

type Side = 'from' | 'to';
type Field = 'name' | 'card' | 'bank';
type Party = Record<Field, string | null>;
type PartyRow = { side: Side | 'both'; pieces: string[] };

/** The labels of a block, at the start of a piece; `\b` does not see the end of a Cyrillic word. */
const FIELD_LABELS: ReadonlyArray<[Field, RegExp]> = [
  ['name', /^имя(?=[\s:]|$):?\s*/i],
  ['card', /^карта(?=[\s:]|$):?\s*/i],
  ['bank', /^банк(?=[\s:]|$):?\s*/i],
];
const ANY_LABEL = /^(?:имя|карта|банк|сч[её]т|создание|дата)(?=[\s:/]|$)/i;

/** The rows under the heads «Отправитель» and «Получатель», top to bottom: under a row of both heads, or of one. */
function partyRows(doc: ReceiptDocument): PartyRow[] {
  const rows: PartyRow[] = [];
  let side: PartyRow['side'] | null = null;
  for (const line of doc.lines) {
    const pieces = line.split('\t');
    const heads = pieces.map(piece => /^(отправитель|получатель):?$/i.exec(piece)?.[1].toLowerCase());
    if (heads.every(head => head !== undefined)) {
      side = heads.length > 1 ? 'both' : heads[0] === 'отправитель' ? 'from' : 'to';
      continue;
    }
    if (side !== null) rows.push({ side, pieces });
  }
  return rows;
}

/**
 * Each block's «Имя», «Карта» and «Банк»: on a row under both heads the first piece of a label is the sender's, the
 * second the recipient's; under one head — that block's. A label alone on its row takes the next row as its value.
 */
function partiesOf(doc: ReceiptDocument): Record<Side, Party> {
  const parties: Record<Side, Party> = { from: { name: null, card: null, bank: null }, to: { name: null, card: null, bank: null } };
  const rows = partyRows(doc);
  for (const [index, { side, pieces }] of rows.entries()) {
    for (const piece of pieces) {
      const found = FIELD_LABELS.find(([, label]) => label.test(piece));
      if (!found) continue;
      const [field, label] = found;
      const owner = side === 'both' ? (['from', 'to'] as const).find(key => parties[key][field] === null) : side;
      if (owner === undefined || parties[owner][field] !== null) continue;
      parties[owner][field] = fieldValue(piece.replace(label, '').trim(), pieces.length, rows[index + 1]);
    }
  }
  return parties;
}

/**
 * A field's value: what follows its label, or — a label alone on its row — the next row. An empty field («Счёт» of a
 * card the bank does not name) leaves the next label's row alone.
 */
function fieldValue(own: string, piecesOnRow: number, nextRow: PartyRow | undefined): string {
  const next = nextRow?.pieces.join(' ') ?? '';
  return own === '' && piecesOnRow === 1 && !ANY_LABEL.test(next) ? next : own;
}

/** A block's card with its holder's name; null when the block has no card. */
function cardOf(party: Party): ReceiptCard | null {
  const last4 = cardOfText(party.card)?.last4;
  return last4 === undefined ? null : { last4, name: party.name ?? '' };
}
