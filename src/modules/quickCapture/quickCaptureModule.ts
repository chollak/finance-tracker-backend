import { VoiceProcessingModule } from '../voiceProcessing/voiceProcessingModule';
import { QuickCaptureService } from './application/quickCaptureService';
import { CaptureLeftoversStore, CaptureReplay } from './domain/quickCaptureTypes';
import { CreateTransactionUseCase } from '../transaction/application/createTransaction';

export class QuickCaptureModule {
  constructor(private quickCaptureService: QuickCaptureService) {}

  /**
   * Quick capture reuses the existing text pipeline rather than owning a parser of its own,
   * so every client goes through the same conservative semantic safeguards. A payment from Apple Pay is
   * written by the same records, without the parser (FT-176); a ready record of the iOS app — a quick chip — as it
   * came (#655). What a phrase did not write is kept for its repeat (#440).
   */
  static create(
    voiceModule: VoiceProcessingModule,
    replay?: CaptureReplay,
    createRecord?: CreateTransactionUseCase,
    leftovers?: CaptureLeftoversStore
  ): QuickCaptureModule {
    return new QuickCaptureModule(
      new QuickCaptureService(
        voiceModule.getProcessTextInputUseCase(), replay, undefined, voiceModule.getRecordPaymentUseCase(), createRecord, leftovers
      )
    );
  }

  getQuickCaptureService(): QuickCaptureService {
    return this.quickCaptureService;
  }
}
