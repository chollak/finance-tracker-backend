import { PaymentHistory } from '../domain/paymentHistory';
import fs from 'fs/promises';
import { spawn } from 'child_process';
import { VoiceInput } from '../domain/voiceInput';
import { ProcessedTransaction } from '../domain/processedTransaction';
import { TranscriptionService } from '../domain/transcriptionService';
import { CreateTransactionUseCase } from '../../transaction/application/createTransaction';
import { ErrorFactory } from '../../../shared/domain/errors/AppError';
import { Validators } from '../../../shared/application/validation/validators';
import { getLogger, LogCategory } from '../../../shared/application/logging';
import { UserCategorySource } from '../domain/categoryPrompt';
import { analysisContextFor, learnedWordsFor } from './captureSources';
import { LearnedCategoryWords, MerchantRuleSource } from '../domain/categoryGuess';
import { ParsedRecordWriter } from './writeParsedRecords';
import { OwnTransfers } from '../domain/ownTransfers';
import { AudioConversionError, HeardTextTooLongError, NoSpeechDetectedError } from '../domain/voiceErrors';
import { MAX_CAPTURE_TEXT_LENGTH } from '../domain/captureTextLimit';
import { todayDateOnly } from '../../../shared/domain/dates/dateOnly';
import { checkAiAnswer } from './checkAiAnswer';

const logger = getLogger(LogCategory.OPENAI);

function convertOggToMp3(input: string, output: string): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const ffmpeg = spawn('ffmpeg', ['-y', '-i', input, output]);

      ffmpeg.on('error', (err) => {
        reject(ErrorFactory.externalService('FFmpeg', err));
      });

      ffmpeg.on('close', (code, signal) => {
        if (code === 0) {
          resolve();
        } else {
          reject(
            ErrorFactory.externalService(
              'FFmpeg',
              new Error(`FFmpeg process exited with code ${code}, signal: ${signal}`)
            )
          );
        }
      });
    } catch (error) {
      reject(ErrorFactory.externalService('FFmpeg Setup', error instanceof Error ? error : undefined));
    }
  });
}

/** Removes a voice file if it is there; one already gone is fine. */
async function removeVoiceFile(file: string): Promise<void> {
  try {
    await fs.unlink(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('Failed to remove a voice file', { error: (error as Error).message });
    }
  }
}

export interface ProcessVoiceOptions {
  /**
   * What was heard, before it is parsed into records. It returns true when the caller has used the text
   * itself (the bot's open «Сумму» question takes a spoken amount, FT-122); nothing is then parsed or
   * written.
   */
  takeHeardText?: (text: string) => Promise<boolean>;
}

export class ProcessVoiceInputUseCase {
  /** Writes what was read, as the text path does (#301). */
  private readonly writer: ParsedRecordWriter;

  constructor(
    private openAIService: TranscriptionService,
    createTransactionUseCase: CreateTransactionUseCase,
    private categorySource?: UserCategorySource,
    /** Learned words, so a category a learned pattern gives is not called a guess (FT-138). */
    private learnedWords?: LearnedCategoryWords,
    /** Makes a transfer between own accounts a phrase names (#763). */
    ownTransfers?: OwnTransfers,
    /** «Магазин → категория» (#918): a spending at a merchant of a rule goes to its category. */
    merchantRules?: MerchantRuleSource,
    /** What the user already looked at (#926): a record naming only its merchant goes where they last left it. */
    history?: PaymentHistory
  ) {
    this.writer = new ParsedRecordWriter(createTransactionUseCase, ownTransfers, merchantRules, history);
  }

  async execute(input: VoiceInput, options: ProcessVoiceOptions = {}): Promise<ProcessedTransaction> {
    // Input validation
    const filePathValidation = Validators.required(input.filePath, 'filePath');
    if (!filePathValidation.success) {
      throw filePathValidation.error;
    }

    const userIdValidation = Validators.required(input.userId, 'userId');
    if (!userIdValidation.success) {
      throw userIdValidation.error;
    }

    const fileExt = '.mp3';
    const newFilePath = input.filePath + fileExt;

    try {
      // Check if input file exists
      try {
        await fs.access(input.filePath);
      } catch (error) {
        throw ErrorFactory.validation(`Voice file not found: ${input.filePath}`);
      }

      // Try to convert audio format
      try {
        await convertOggToMp3(input.filePath, newFilePath);
      } catch (ffmpegError) {
        logger.warn('FFmpeg conversion failed, trying fallback rename', { error: (ffmpegError as Error).message });
        try {
          await fs.rename(input.filePath, newFilePath);
        } catch (renameError) {
          throw new AudioConversionError(ffmpegError, renameError);
        }
      }

      // Transcribe audio to text
      const recognizedText = await this.openAIService.transcribe(newFilePath);

      if (!recognizedText || recognizedText.trim().length === 0) {
        throw new NoSpeechDetectedError();
      }

      // Longer than the capture path parses (#310): refused whole — the first 2000 characters could stop in the
      // middle of a spending and lose the rest without a word. Not an answer to «Сумму» either
      if (recognizedText.length > MAX_CAPTURE_TEXT_LENGTH) {
        logger.warn('Heard text is longer than the capture path parses; nothing written', { textLength: recognizedText.length });
        throw new HeardTextTooLongError(recognizedText.length);
      }

      if (options.takeHeardText && await options.takeHeardText(recognizedText)) {
        return { text: recognizedText, transactions: [] };
      }

      // Analyze the text with the user's categories (FT-099), counting «вчера» from the day it was said (FT-182)
      const today = input.today ?? todayDateOnly();
      // Checked here as well as by the writer: the items named without an amount are answered before it (#300)
      const parsed = checkAiAnswer(await this.openAIService.analyzeInput(
        recognizedText,
        { ...(await analysisContextFor(this.categorySource, input.userId.trim())), today }
      ), recognizedText, today);

      // Named without an amount: nothing is written for them, the bot asks «Сколько?» (FT-123)
      const withoutAmount = parsed.withoutAmount ?? [];

      // Log if nothing found: how much was heard, not the words (#269)
      if (parsed.transactions.length === 0) {
        logger.warn('No transactions found in voice input', {
          textLength: recognizedText.length,
          withoutAmount: withoutAmount.length,
        });
        return { text: recognizedText, transactions: [], ...(withoutAmount.length ? { withoutAmount } : {}) };
      }

      // What was read is checked against what was heard and written by the code the text path writes with (#301).
      // Every category here is the AI's choice: a voice has no text fast paths (FT-138). A record the AI gave no note
      // has what was heard, cut by the writer to the limit of a note, as any note is (#299)
      return await this.writer.writeParsed(parsed, {
        text: recognizedText,
        input: 'voice',
        clientId: input.clientId,
        source: input.source,
        userId: input.userId.trim(),
        fastPath: false,
        learned: parsed.transactions.length > 0 ? await learnedWordsFor(this.learnedWords, input.userId.trim()) : new Map<string, readonly string[]>(),
        today,
      });
    } finally {
      // Both the voice and its .mp3, whichever is there: converted, both are; after a failed ffmpeg the voice was
      // renamed to the .mp3. A file left in the bot's downloads/ would stop live-update.sh (FT-216)
      await Promise.all([input.filePath, newFilePath].map(removeVoiceFile));
    }
  }
}
