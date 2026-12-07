import { TranscriptionService } from './domain/transcriptionService';
import { ProcessVoiceInputUseCase } from './application/processVoiceInput';
import { ProcessTextInputUseCase } from './application/processTextInput';
import { RecordPaymentUseCase } from './application/recordPayment';
import { TransactionModule } from '../transaction/transactionModule';
import { DebtModule } from '../debt/debtModule';
import { UserCategorySource } from './domain/categoryPrompt';
import { LearnedCategoryWords, MerchantRuleSource } from './domain/categoryGuess';
import { OwnTransfers } from './domain/ownTransfers';

export class VoiceProcessingModule {
  /** Transfers between own accounts a phrase names (#763); without it such a phrase is refused. */
  private ownTransfers?: OwnTransfers;

  constructor(
    private openAIService: TranscriptionService,
    private transactionModule: TransactionModule,
    private debtModule?: DebtModule,
    /** The user's categories for the parser prompt (FT-099). */
    private categorySource?: UserCategorySource,
    /** Learned words: a category a learned pattern gives is not the AI's guess (FT-138). */
    private learnedWords?: LearnedCategoryWords,
    /** «Магазин → категория» (roadmap №4): the user's rules come first for a card payment. */
    private merchantRules?: MerchantRuleSource
  ) {}

  setOwnTransfers(ownTransfers: OwnTransfers): void {
    this.ownTransfers = ownTransfers;
  }

  getProcessVoiceInputUseCase(): ProcessVoiceInputUseCase {
    return new ProcessVoiceInputUseCase(
      this.openAIService,
      this.transactionModule.getCreateTransactionUseCase(),
      this.debtModule?.createDebtUseCase,
      this.categorySource,
      this.learnedWords,
      this.ownTransfers
    );
  }

  /** A card payment the iOS app sends ready: only its category is chosen (FT-176). */
  getRecordPaymentUseCase(): RecordPaymentUseCase {
    return new RecordPaymentUseCase(
      this.openAIService,
      this.transactionModule.getCreateTransactionUseCase(),
      this.categorySource,
      this.learnedWords,
      this.merchantRules
    );
  }

  getProcessTextInputUseCase(): ProcessTextInputUseCase {
    return new ProcessTextInputUseCase(
      this.openAIService,
      this.transactionModule.getCreateTransactionUseCase(),
      this.debtModule?.createDebtUseCase,
      this.categorySource,
      this.learnedWords,
      this.ownTransfers
    );
  }
}
