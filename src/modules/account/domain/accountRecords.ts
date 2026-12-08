import { Transaction } from '../../transaction/domain/transactionEntity';

/** Days of the account screen, both included, YYYY-MM-DD; a side left out is open (FT-118). */
export interface AccountRecordRange {
  from?: string;
  to?: string;
}

/** Port to the transaction module: the records written to one of the user's accounts (FT-104). */
export interface AccountRecordSource {
  /**
   * The account's records; with `range`, a source may leave out those outside it (#840) — the screen filters by the
   * range again, so a source that returns them all is still right.
   */
  recordsOf(userId: string, accountId: string, range?: AccountRecordRange): Promise<Transaction[]>;
  /**
   * The day of the account's newest record before `day`, or null (FT-118). A source without it is asked for all the
   * account's records instead: the screen finds the day among them.
   */
  latestDayBefore?(userId: string, accountId: string, day: string): Promise<string | null>;
}
