/**
 * What the user has already looked at (#920): records with a merchant and without «!» — confirmed with «Ок», edited, or
 * written sure. A payment at such a merchant takes the category the user last left there, and a payment the same as one
 * of them — merchant, account, amount, category — needs no look again: the daily fare, the morning coffee.
 */
export interface ConfirmedRecord {
  merchant: string;
  /** A visible category of the user. */
  categoryId: string;
  accountId: string;
  amountMinor: number;
  currency: string;
}

export interface PaymentHistory {
  /** The user's records without «!», with a merchant and a visible category, newest first. */
  confirmedRecords(userId: string): Promise<ConfirmedRecord[]>;
}
