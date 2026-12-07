import { normalizeText } from '../statementCells';
import { cardOfText, dateTimeOfText, ReceiptDocument, sumsOfText } from './receiptDocument';
import { ReceiptCard, ReceiptRule } from './receiptRule';

/**
 * Uzum Bank's receipt of a transfer (#650), the app's «Поделиться или сохранить» — a PDF named «…_uzum.pdf», as the
 * payment's (`uzumReceipt.ts`), with English labels: «Sender» / «Receiver» `999999******NNNN`, «Sender name» /
 * «Receiver name», «Transaction ID» (a uuid), «Transaction date» and «Received date» «DD.MM.YYYY HH:MM:SS», local time,
 * «Receiver fee», «Receiver amount», «Sender fee», «Sender amount» «999,999.99 UZS» — a comma parts the thousands.
 * A fee is a purchase of its own (`…:fee`): «Sender fee» when «Sender amount» does not hold it already, and «Receiver
 * fee» when «Receiver amount» is what was sent less it (#647).
 *
 * The time is «Transaction date»; «Received date» is when the money reached the card. The debit is «Sender amount»,
 * the credit «Receiver amount»; «Sender fee» above 0 is a fee of its own. The receipt does not say whose the cards
 * are: the same holder's name on both sides — in any order of its words — is a move between own cards; otherwise a
 * transfer, and the review pairs it into a move when both cards are the user's accounts.
 */
type Label =
  | 'sender' | 'sender name' | 'receiver' | 'receiver name' | 'transaction id' | 'transaction date' | 'received date'
  | 'receiver fee' | 'receiver amount' | 'sender fee' | 'sender amount';

/** Longest first: «Sender name» is not «Sender» with the value «name …». */
const LABELS: readonly Label[] = ([
  'sender', 'sender name', 'receiver', 'receiver name', 'transaction id', 'transaction date', 'received date',
  'receiver fee', 'receiver amount', 'sender fee', 'sender amount',
] as const).slice().sort((a, b) => b.length - a.length);

/** The labels only this receipt has: with them it is a transfer of Uzum Bank, whatever the file's name. */
const OWN_LABELS: readonly Label[] = ['transaction id', 'sender amount', 'receiver amount'];

function labelOf(line: string): Label | undefined {
  return LABELS.find(label => line === label || line.startsWith(`${label} `));
}

/**
 * The values by their labels. A row's value is the rest of the label's line; a label alone on its line takes the next
 * line that is not a label — so a value under its label and the columns of a PDF read without rows (every label, then
 * every value in the same order) are read too.
 */
function fieldsOf(doc: ReceiptDocument): Partial<Record<Label, string>> {
  const fields: Partial<Record<Label, string>> = {};
  const underLabels: Partial<Record<Label, string>> = {};
  const waiting: Label[] = [];
  doc.normalized.forEach((line, index) => {
    const label = labelOf(line);
    if (label === undefined) {
      const next = waiting.shift();
      if (next !== undefined) underLabels[next] = doc.lines[index].replace(/\t/g, ' ');
      return;
    }
    const rest = doc.lines[index].slice(label.length).replace(/\t/g, ' ').trim();
    if (rest === '') waiting.push(label);
    else fields[label] ??= rest;
  });
  // A label left without its value (#647): read as columns, every value after it went to the label before — none is
  // trusted, rather than a fee read as the amount
  return waiting.length > 0 ? fields : { ...underLabels, ...fields };
}

function cardOf(card: string | undefined, name: string | undefined): ReceiptCard | null {
  const last4 = cardOfText(card ?? null)?.last4;
  return last4 === undefined ? null : { last4, name: name ?? '' };
}

/** One holder: the same words of the name, in any order («IVANOV IVAN» and «IVAN IVANOV»). */
function sameHolder(from: ReceiptCard, to: ReceiptCard): boolean {
  const words = (name: string) => normalizeText(name).split(/\s+/).filter(word => word !== '').sort().join(' ');
  return words(from.name) !== '' && words(from.name) === words(to.name);
}

const sums = (value: string | undefined): number | null => (value === undefined ? null : sumsOfText(value));

export const uzumTransferReceipt: ReceiptRule = {
  bank: 'uzum',

  recognizes: doc => OWN_LABELS.every(label => doc.normalized.some(line => labelOf(line) === label)),

  mentions: () => false,

  read: doc => {
    const fields = fieldsOf(doc);
    const occurredAt = fields['transaction date'] === undefined ? null : dateTimeOfText(fields['transaction date']);
    const from = cardOf(fields.sender, fields['sender name']);
    const to = cardOf(fields.receiver, fields['receiver name']);
    const amountMinor = sums(fields['sender amount']);
    const creditMinor = sums(fields['receiver amount']);
    const feeMinor = fields['sender fee'] === undefined ? 0 : sums(fields['sender fee']);
    const receiverFeeMinor = fields['receiver fee'] === undefined ? 0 : sums(fields['receiver fee']);
    if (occurredAt === null || from === null || amountMinor === null || amountMinor <= 0) return 'incomplete';
    // An amount in another currency on the other side or in a fee: not a receipt in sums
    if ((fields['receiver amount'] !== undefined && creditMinor === null) || feeMinor === null || receiverFeeMinor === null) return 'incomplete';
    // «Sender amount» with the fee in it already — what is left is exactly what the recipient got (#647): the fee is
    // not added a second time
    const withFee = feeMinor > 0 && creditMinor !== null && amountMinor - feeMinor === creditMinor;
    const sentMinor = withFee ? amountMinor - feeMinor : amountMinor;
    // «Receiver fee» taken from what was sent (#647): the move is what reached the card, the receiver's fee joins the
    // sender's as the fee — the pair stays equal, and two own cards are still one move
    const lessReceiverFee = receiverFeeMinor > 0 && creditMinor !== null && creditMinor + receiverFeeMinor === sentMinor;
    const movedMinor = lessReceiverFee ? creditMinor : sentMinor;
    const allFeesMinor = feeMinor + (lessReceiverFee ? receiverFeeMinor : 0);
    return {
      bank: 'uzum',
      receiptId: fields['transaction id'] ?? null,
      kind: to !== null && sameHolder(from, to) ? 'own_transfer' : 'transfer',
      occurredAt,
      amountMinor: movedMinor,
      totalMinor: allFeesMinor > 0 ? movedMinor + allFeesMinor : null,
      ...(creditMinor !== null && creditMinor > 0 ? { creditMinor } : {}),
      from,
      to,
      merchant: '',
      statusLabel: '',
      rawKey: [],
    };
  },
};
