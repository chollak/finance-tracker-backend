import { TranscriptionService } from './domain/transcriptionService';
import { ProcessVoiceInputUseCase } from './application/processVoiceInput';
import { ProcessTextInputUseCase } from './application/processTextInput';
import { RecordPaymentUseCase } from './application/recordPayment';
import { TransactionModule } from '../transaction/transactionModule';
import { UserCategorySource } from './domain/categoryPrompt';
import { LearnedCategoryWords, MerchantRuleSource } from './domain/categoryGuess';
import { OwnTransfers } from './domain/ownTransfers';
import { PaymentHistory } from './domain/paymentHistory';

export class VoiceProcessingModule {
  constructor(
    private openAIService: TranscriptionService,
    private transactionModule: TransactionModule,
    /** The user's categories for the parser prompt (FT-099). */
    private categorySource?: UserCategorySource,
    /** Learned words: a category a learned pattern gives is not the AI's guess (FT-138). */
    private learnedWords?: LearnedCategoryWords,
    /** «Магазин → категория» (roadmap №4): the user's rules come first for a card payment and a phrase (#918). */
    private merchantRules?: MerchantRuleSource,
    /** Transfers between own accounts a phrase names (#763); without it such a phrase is refused. */
    private ownTransfers?: OwnTransfers,
    /** What the user already looked at (#920): a card payment like it needs no «!». */
    private paymentHistory?: PaymentHistory
  ) {}

  getProcessVoiceInputUseCase(): ProcessVoiceInputUseCase {
    return new ProcessVoiceInputUseCase(
      this.openAIService,
      this.transactionModule.getCreateTransactionUseCase(),
      this.categorySource,
      this.learnedWords,
      this.ownTransfers,
      this.merchantRules,
      this.paymentHistory
    );
  }

  /** A card payment the iOS app sends ready: only its category is chosen (FT-176). */
  getRecordPaymentUseCase(): RecordPaymentUseCase {
    return new RecordPaymentUseCase(
      this.openAIService,
      this.transactionModule.getCreateTransactionUseCase(),
      this.categorySource,
      this.learnedWords,
      this.merchantRules,
      this.paymentHistory
    );
  }

  getProcessTextInputUseCase(): ProcessTextInputUseCase {
    return new ProcessTextInputUseCase(
      this.openAIService,
      this.transactionModule.getCreateTransactionUseCase(),
      this.categorySource,
      this.learnedWords,
      this.ownTransfers,
      this.merchantRules,
      this.paymentHistory
    );
  }
}
