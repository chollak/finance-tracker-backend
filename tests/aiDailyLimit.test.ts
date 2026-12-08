import { AiDailyAllowance, AiDailyLimitError } from '../src/shared/domain/ai/aiDailyLimit';
import { AiReader, DailyLimitedAi } from '../src/modules/voiceProcessing/infrastructure/dailyLimitedAi';
import { handleControllerError } from '../src/shared/infrastructure/utils/controllerHelpers';

/**
 * #770 (decision of 2026-12-07): the AI reads at most N things a day for one person — phrases, voices, payment
 * merchants, questions — so one person cannot spend the OpenAI key. The day is Tashkent's.
 */

/** 2026-12-07 23:59:00 in Tashkent (UTC+5). */
const LATE_EVENING = new Date('2026-12-07T18:59:00Z');

function fakeAi(): AiReader & { calls: number } {
  const ai = {
    calls: 0,
    transcribe: async () => 'такси 18к',
    analyzeInput: async () => { ai.calls += 1; return { transactions: [], debts: [] }; },
    categoryOfMerchant: async () => { ai.calls += 1; return 'Еда'; },
    assist: async () => { ai.calls += 1; return { kind: 'answer' as const, text: 'ответ' }; },
  };
  return ai;
}

describe('AiDailyAllowance (#770)', () => {
  it('takes the limit, refuses the next, and gives the readings back on the next Tashkent day', () => {
    let now = LATE_EVENING;
    const allowance = new AiDailyAllowance(3, () => now);

    expect([1, 2, 3].map(() => allowance.take('597843119'))).toEqual([true, true, true]);
    expect(allowance.take('597843119')).toBe(false);

    now = new Date('2026-12-07T19:00:00Z'); // 00:00 on 2026-12-08 in Tashkent
    expect(allowance.take('597843119')).toBe(true);
  });

  it('people do not share the limit', () => {
    const allowance = new AiDailyAllowance(1, () => LATE_EVENING);

    expect(allowance.take('111')).toBe(true);
    expect(allowance.take('222')).toBe(true);
    expect(allowance.take('111')).toBe(false);
  });

  it('0 turns the limit off; a reading with no person is not counted', () => {
    const off = new AiDailyAllowance(0, () => LATE_EVENING);
    expect(Array.from({ length: 500 }, () => off.take('111')).every(Boolean)).toBe(true);

    const allowance = new AiDailyAllowance(1, () => LATE_EVENING);
    expect(allowance.take(undefined)).toBe(true);
    expect(allowance.take(undefined)).toBe(true);
  });

  it('the readings come back at midnight in Tashkent: 60 seconds before it', () => {
    expect(new AiDailyAllowance(1, () => LATE_EVENING).secondsUntilTomorrow()).toBe(60);
  });
});

describe('DailyLimitedAi (#770)', () => {
  it('a phrase, a payment merchant and a question count one each; over the limit OpenAI is not called', async () => {
    const ai = fakeAi();
    const limited = new DailyLimitedAi(ai, new AiDailyAllowance(3, () => LATE_EVENING));

    await limited.analyzeInput('такси 18к', { userId: 'u1' });
    await limited.categoryOfMerchant('KORZINKA', { userId: 'u1' });
    await limited.assist({ question: 'сколько на еду?', facts: 'факты', today: '2026-12-07', userId: 'u1' });

    await expect(limited.analyzeInput('кофе 20к', { userId: 'u1' })).rejects.toEqual(expect.any(AiDailyLimitError));
    expect(ai.calls).toBe(3);
  });

  it('hearing a voice is not counted: its reading is', async () => {
    const ai = fakeAi();
    const limited = new DailyLimitedAi(ai, new AiDailyAllowance(1, () => LATE_EVENING));

    await limited.transcribe('voice.mp3');
    await limited.transcribe('voice.mp3');
    await limited.analyzeInput('такси 18к', { userId: 'u1' });

    await expect(limited.assist({ question: '?', facts: 'факты', today: '2026-12-07', userId: 'u1' })).rejects.toBeInstanceOf(AiDailyLimitError);
  });

  it('the refusal is 429 AI_DAILY_LIMIT with Retry-After until the next day', async () => {
    const limited = new DailyLimitedAi(fakeAi(), new AiDailyAllowance(1, () => LATE_EVENING));
    await limited.analyzeInput('такси 18к', { userId: 'u1' });
    const refusal = await limited.analyzeInput('кофе', { userId: 'u1' }).catch((error: unknown) => error);

    const res = { headers: {} as Record<string, string>, statusCode: 0, body: undefined as any,
      setHeader(name: string, value: string) { this.headers[name] = value; },
      status(code: number) { this.statusCode = code; return this; },
      json(body: unknown) { this.body = body; return this; } };
    handleControllerError(refusal, res as never);

    expect(res.statusCode).toBe(429);
    expect(res.headers['Retry-After']).toBe('60');
    expect(res.body.error).toEqual(expect.objectContaining({ code: 'AI_DAILY_LIMIT', context: { limit: 1 } }));
  });
});
