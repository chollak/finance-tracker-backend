import { VoiceProcessingModule } from '../voiceProcessing/voiceProcessingModule';
import { QuickCaptureService } from './application/quickCaptureService';
import { CaptureCommands, CaptureLeftoversStore, CaptureReplay } from './domain/quickCaptureTypes';
import { CreateTransactionUseCase } from '../transaction/application/createTransaction';

/**
 * A phrase's leftovers are kept this long (#686): a repeat after a lost answer comes within minutes or days — the
 * phone's queue gives up long before — so older rows only grow the table.
 */
export const LEFTOVERS_KEEP_DAYS = 90;

export class QuickCaptureModule {
  constructor(
    private quickCaptureService: QuickCaptureService,
    private leftovers?: CaptureLeftoversStore
  ) {}

  /**
   * Quick capture reuses the existing text pipeline rather than owning a parser of its own,
   * so every client goes through the same conservative semantic safeguards. A payment from Apple Pay is
   * written by the same records, without the parser (FT-176); a ready record of the iOS app — a quick chip — as it
   * came (#655). What a phrase did not write is kept for its repeat (#440). A phrase that is a command over past
   * records goes to the assistant (#896).
   */
  static create(
    voiceModule: VoiceProcessingModule,
    replay?: CaptureReplay,
    createRecord?: CreateTransactionUseCase,
    leftovers?: CaptureLeftoversStore,
    commands?: CaptureCommands
  ): QuickCaptureModule {
    return new QuickCaptureModule(
      new QuickCaptureService(
        voiceModule.getProcessTextInputUseCase(), replay, undefined, voiceModule.getRecordPaymentUseCase(), createRecord, leftovers, commands
      ),
      leftovers
    );
  }

  /** At the start, as the sync tombstones (#480): leftovers older than 90 days go. Returns how many. */
  purgeOldLeftovers(now: Date = new Date()): Promise<number> {
    if (!this.leftovers) return Promise.resolve(0);
    return this.leftovers.purgeOlderThan(new Date(now.getTime() - LEFTOVERS_KEEP_DAYS * 24 * 60 * 60 * 1000));
  }

  getQuickCaptureService(): QuickCaptureService {
    return this.quickCaptureService;
  }
}
