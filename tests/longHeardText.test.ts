import fs from 'fs';
import os from 'os';
import path from 'path';
import { ProcessVoiceInputUseCase } from '../src/modules/voiceProcessing/application/processVoiceInput';
import { TranscriptionService } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { CreateTransactionUseCase } from '../src/modules/transaction/application/createTransaction';
import { MAX_CAPTURE_TEXT_LENGTH } from '../src/modules/voiceProcessing/domain/captureTextLimit';
import { HeardTextTooLongError } from '../src/modules/voiceProcessing/domain/voiceErrors';
import { ValidationError } from '../src/shared/domain/errors/AppError';

/**
 * #310: a voice heard longer than the capture API parses (2000 characters) is not parsed at all: nothing written, not
 * its first 2000 characters — a cut can stop in the middle of a spending and lose the rest without a word. Neither is
 * it taken as the answer to «Сумму». ffmpeg is faked: it is not there, so the voice is renamed to its .mp3.
 */
jest.mock('child_process', () => {
  const actual = jest.requireActual('child_process');
  const { EventEmitter } = jest.requireActual('events');
  return {
    ...actual,
    spawn: jest.fn(() => {
      const ffmpeg = new EventEmitter();
      setImmediate(() => ffmpeg.emit('error', Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' })));
      return ffmpeg;
    }),
  };
});

describe('a voice heard longer than the API takes (#310)', () => {
  let dir: string;
  let analyzeInput: jest.Mock;
  let createTransaction: jest.Mock;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), '310-heard-'));
    analyzeInput = jest.fn().mockResolvedValue({ transactions: [], debts: [] });
    createTransaction = jest.fn();
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function useCase(heard: string): ProcessVoiceInputUseCase {
    const parser = { transcribe: jest.fn().mockResolvedValue(heard), analyzeInput, analyzeTransactions: jest.fn() };
    return new ProcessVoiceInputUseCase(
      parser as unknown as TranscriptionService,
      { execute: createTransaction } as unknown as CreateTransactionUseCase
    );
  }

  function voiceFile(): string {
    const file = path.join(dir, 'voice-1.ogg');
    fs.writeFileSync(file, 'ogg');
    return file;
  }

  it('is refused before it is parsed or offered as an answer, and its files do not stay', async () => {
    const takeHeardText = jest.fn().mockResolvedValue(false);
    const heard = 'кофе тридцать тысяч '.repeat(200).slice(0, MAX_CAPTURE_TEXT_LENGTH + 1);

    const refused = useCase(heard).execute({ filePath: voiceFile(), userId: 'user-1', source: 'telegram' }, { takeHeardText });

    await expect(refused).rejects.toBeInstanceOf(HeardTextTooLongError);
    await expect(refused).rejects.toBeInstanceOf(ValidationError);
    expect(takeHeardText).not.toHaveBeenCalled();
    expect(analyzeInput).not.toHaveBeenCalled();
    expect(createTransaction).not.toHaveBeenCalled();
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('a voice heard exactly as long as the API takes is parsed', async () => {
    const heard = 'кофе тридцать тысяч '.repeat(200).slice(0, MAX_CAPTURE_TEXT_LENGTH);

    await useCase(heard).execute({ filePath: voiceFile(), userId: 'user-1', source: 'telegram' });

    expect(analyzeInput).toHaveBeenCalledWith(heard, expect.anything());
  });
});
