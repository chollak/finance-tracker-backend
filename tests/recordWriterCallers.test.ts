import fs from 'fs/promises';
import { ProcessTextInputUseCase } from '../src/modules/voiceProcessing/application/processTextInput';
import { ProcessVoiceInputUseCase } from '../src/modules/voiceProcessing/application/processVoiceInput';
import { AnalysisResult, ParsedTransaction, TranscriptionService } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { LearnedCategoryWords } from '../src/modules/voiceProcessing/domain/categoryGuess';
import { ItemWithoutAmount } from '../src/modules/voiceProcessing/domain/processedTransaction';
import { CreateTransactionUseCase } from '../src/modules/transaction/application/createTransaction';
import { MAX_NOTE_LENGTH } from '../src/shared/application/validation/validators';

// ffmpeg is faked: a real one on fake audio is one more process per voice test (#295)
jest.mock('child_process', () => jest.requireActual('./helpers/fakeFfmpeg').childProcessWithFakeFfmpeg());

/**
 * #438: what the text path, the voice path and the answer to «Сколько?» hand the one record writer (#301) — each
 * argument here is one a mutation used to survive the whole Jest run with.
 */

const TODAY = '2026-11-04';

/** Every record lands in «Кафе» (`cafe`) — or in «Другое» when the answer says so. */
function creator() {
  let written = 0;
  const execute = jest.fn(async (transaction: any, options: any): Promise<{ success: true; data: string }> => {
    written += 1;
    const other = transaction.category === 'Другое';
    options?.onResolved?.({
      category: other
        ? { id: 'cat-other', name: 'Другое', presetKey: 'other', type: 'expense', isOther: true }
        : { id: 'cat-1', name: 'Кафе', presetKey: 'cafe', type: 'expense', isOther: false },
    });
    return { success: true, data: `tx-${written}` };
  });
  return { useCase: { execute } as unknown as CreateTransactionUseCase, execute };
}

const record = (changes: Partial<ParsedTransaction> = {}): ParsedTransaction => ({
  intent: 'transaction', amount: 25000, category: 'Кафе', type: 'expense', date: TODAY, ...changes,
});

function parser(heard: string, answer: AnalysisResult): TranscriptionService {
  return {
    transcribe: jest.fn().mockResolvedValue(heard),
    analyzeInput: jest.fn().mockResolvedValue(answer),
    analyzeTransactions: jest.fn(),
  } as unknown as TranscriptionService;
}

/** Learned words of the starter «Кафе»: «пятёрочка» is a word only a correction taught. */
const learned: LearnedCategoryWords = {
  learnedCategoryWords: async () => new Map([['cafe', ['пятёрочка']]]),
};

async function sayVoice(
  heard: string,
  answer: AnalysisResult,
  options: { learnedWords?: LearnedCategoryWords; clientId?: string } = {}
) {
  const { useCase, execute } = creator();
  const result = await new ProcessVoiceInputUseCase(parser(heard, answer), useCase, undefined, undefined, options.learnedWords)
    .execute({
      filePath: '/nowhere/voice.ogg',
      userId: 'user-1',
      source: 'telegram',
      today: TODAY,
      ...(options.clientId ? { clientId: options.clientId } : {}),
    });
  return { result, written: execute.mock.calls.map(call => call[0]) };
}

describe('the records of a voice (#438)', () => {
  beforeEach(() => {
    jest.spyOn(fs, 'access').mockResolvedValue(undefined);
    jest.spyOn(fs, 'rename').mockResolvedValue(undefined);
    jest.spyOn(fs, 'unlink').mockResolvedValue(undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('a category the AI chose for a move of money is a guess: a voice is never read by a fast path', async () => {
    const { result } = await sayVoice('перекинул 500000 на карту', {
      transactions: [record({ amount: 500000, category: 'Другое', semanticType: 'own_transfer' })],
      debts: [],
    });

    expect(result.transactions[0].assumptions).toContainEqual({ kind: 'category', name: 'Другое' });
  });

  it('a category a learned word names is not a guess', async () => {
    const { result } = await sayVoice('пятёрочка 25000', { transactions: [record()], debts: [] }, { learnedWords: learned });

    expect(result.transactions[0].assumptions?.map(assumption => assumption.kind)).not.toContain('category');
  });

  it('without the learned word the same category is a guess', async () => {
    const { result } = await sayVoice('пятёрочка 25000', { transactions: [record()], debts: [] });

    expect(result.transactions[0].assumptions).toContainEqual({ kind: 'category', name: 'Кафе' });
  });

  it('its records get the client id of the message: «<id>», «<id>:1»', async () => {
    const { written } = await sayVoice('кофе 25000 и чай 15000', {
      transactions: [record({ description: 'кофе' }), record({ amount: 15000, description: 'чай' })],
      debts: [],
    }, { clientId: 'voice-1' });

    expect(written.map(transaction => transaction.clientId)).toEqual(['voice-1', 'voice-1:1']);
  });

  it('a record the AI gave no note has what was heard, cut to the limit of a note', async () => {
    const heard = `кофе 25000 ${'и ещё немного слов '.repeat(80)}`.trim();
    const { written } = await sayVoice(heard, { transactions: [record()], debts: [] });

    expect(heard.length).toBeGreaterThan(MAX_NOTE_LENGTH);
    expect(written[0].description).toBe(heard.slice(0, MAX_NOTE_LENGTH));
    expect(written[0].originalText).toBe(heard);
  });
});

describe('the records of a phrase (#438)', () => {
  it('a record the AI gave no note has the phrase', async () => {
    const { useCase, execute } = creator();
    const text = 'кофе и булочка за 25000';

    await new ProcessTextInputUseCase(parser('', { transactions: [record()], debts: [] }), useCase)
      .execute(text, 'user-1', { source: 'miniapp', today: TODAY });

    expect(execute.mock.calls[0][0].description).toBe(text);
  });
});

describe('the record of an answer to «Сколько?» (#438)', () => {
  it('its category is the one the AI chose when it read the phrase: a guess unless a word names it', async () => {
    const { useCase } = creator();
    const item: ItemWithoutAmount = {
      description: 'перекинул на карту', category: 'Другое', type: 'expense', semanticType: 'own_transfer', date: TODAY,
    };

    const written = await new ProcessTextInputUseCase(parser('', { transactions: [], debts: [] }), useCase)
      .executeWithAmount(item, { amount: 500000, currency: 'UZS', text: '500000' }, 'user-1', { source: 'miniapp', today: TODAY });

    expect('refused' in written).toBe(false);
    expect('refused' in written ? [] : written.assumptions).toContainEqual({ kind: 'category', name: 'Другое' });
  });
});
