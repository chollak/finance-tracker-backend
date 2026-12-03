import { AppError, ExternalServiceError, StorageError, ValidationError } from '../../../shared/domain/errors/AppError';
import { MAX_CAPTURE_TEXT_LENGTH } from './captureTextLimit';

/**
 * A voice message in which nothing was heard (FT-123): the bot answers «Не расслышал» with an example phrase.
 * An `ExternalServiceError` by its class only: the bot checks for it first; nothing else catches it — the web voice
 * routes are gone (#221).
 */
export class NoSpeechDetectedError extends ExternalServiceError {
  constructor() {
    super('Voice Transcription', new Error('No speech detected in audio'));
  }
}

/**
 * A voice that could not be made into the `.mp3` the speech recognition reads (#446): ffmpeg failed and so did renaming
 * the file to it. No service failed, so not an `ExternalServiceError` — the bot answers «не получилось открыть
 * голосовое», not «сервис распознавания не ответил». Both causes are in the message, which is for the log only.
 */
export class AudioConversionError extends AppError {
  readonly code = 'AUDIO_CONVERSION_ERROR';
  readonly statusCode = 500;

  constructor(ffmpegError: unknown, renameError: unknown) {
    super(`Voice could not be converted. FFmpeg: ${reasonOf(ffmpegError)}. Rename: ${reasonOf(renameError)}`);
  }
}

/** An error's text for the log; the ffmpeg failure carries ffmpeg's own words in `context.originalError`. */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error instanceof AppError ? error.context?.originalError : undefined;
  return typeof cause === 'string' && cause ? `${error.message} (${cause})` : error.message;
}

/**
 * A voice heard longer than the capture path parses (#310): nothing of it is parsed or written, the bot says so.
 * A `ValidationError`, as the API answers a text that long. It carries the length only, never the words (#269).
 */
export class HeardTextTooLongError extends ValidationError {
  constructor(readonly heardLength: number) {
    super(`Heard text is too long (${heardLength} characters, maximum ${MAX_CAPTURE_TEXT_LENGTH})`, 'text');
  }
}

/**
 * A record of a phrase, a voice or an answer to «Сколько?» could not be written (#299): the database is busy, the
 * disk, a lookup that threw. Nothing of the phrase is left written, so the same capture can be sent again — the iOS
 * queue and the Mini App do it on a 5xx, the bot asks the person to. A `StorageError`: `500 INTERNAL_ERROR` with this
 * message only, the cause is in the log. Before, the record was dropped silently and the answer was «не нашёл
 * операцию», which a client takes as final.
 */
export class CaptureNotSavedError extends StorageError {
  constructor() {
    super('The capture was not saved, send it again');
  }
}
