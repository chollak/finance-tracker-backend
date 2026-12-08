import { AnalysisResult, TranscriptionService } from '../domain/transcriptionService';
import { AnalysisContext } from '../domain/categoryPrompt';
import { AssistantRequest, AssistantTurn } from '../../transaction/domain/assistantCommand';
import { AiDailyAllowance, AiDailyLimitError } from '../../../shared/domain/ai/aiDailyLimit';

/** The AI with the assistant of «Спросить Kapelka» (roadmap №9, #896), as `OpenAITranscriptionService` is. */
export interface AiReader extends TranscriptionService {
  assist(request: AssistantRequest): Promise<AssistantTurn>;
}

/**
 * The AI with a daily limit per person (#770). A phrase, a voice (its reading, once heard), a payment's merchant and a
 * question or command count one each; over the limit they throw `AiDailyLimitError` and OpenAI is not called. Hearing a voice is
 * not counted: it has no person, and its reading right after is the one that counts.
 */
export class DailyLimitedAi implements AiReader {
  constructor(
    private readonly ai: AiReader,
    private readonly allowance: AiDailyAllowance
  ) {}

  transcribe(filePath: string): Promise<string> {
    return this.ai.transcribe(filePath);
  }

  async analyzeInput(text: string, context?: AnalysisContext): Promise<AnalysisResult> {
    this.take(context?.userId);
    return this.ai.analyzeInput(text, context);
  }

  async categoryOfMerchant(merchant: string, context?: AnalysisContext): Promise<string> {
    this.take(context?.userId);
    return this.ai.categoryOfMerchant(merchant, context);
  }

  async assist(request: AssistantRequest): Promise<AssistantTurn> {
    this.take(request.userId);
    return this.ai.assist(request);
  }

  private take(userId: string | undefined): void {
    if (!this.allowance.take(userId)) {
      throw new AiDailyLimitError(this.allowance.limit, this.allowance.secondsUntilTomorrow());
    }
  }
}
