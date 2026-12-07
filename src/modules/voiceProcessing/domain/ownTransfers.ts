/**
 * Moves money between two of the user's own accounts when a phrase says so (#763): «перевёл 200к с карты на
 * наличные». The account module makes it; the capture only knows this port.
 */
export interface OwnTransferRequest {
  userId: string;
  fromAccountId: string;
  toAccountId: string;
  /** In the accounts' one currency, minor units, above zero. */
  amountMinor: number;
  /** YYYY-MM-DD. */
  date: string;
  note: string | null;
  /** The capture's id (FT-106): the same id again returns the transfer it made. */
  clientId?: string;
}

/** Made, or found made by an earlier send of the same capture; `refused` when the accounts do not allow it. */
export type OwnTransferOutcome = { id: string; repeated: boolean } | { refused: true };

export interface OwnTransfers {
  /** A failure to store is thrown; a transfer the accounts do not allow is `{ refused: true }`. */
  transfer(request: OwnTransferRequest): Promise<OwnTransferOutcome>;
}
