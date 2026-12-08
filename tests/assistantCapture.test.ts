import { QuickCaptureService } from '../src/modules/quickCapture/application/quickCaptureService';
import { CaptureAssistantReply, CaptureCommands } from '../src/modules/quickCapture/domain/quickCaptureTypes';
import { ProcessTextInputUseCase } from '../src/modules/voiceProcessing/application/processTextInput';
import { looksLikeRecordCommand } from '../src/modules/transaction/domain/assistantCommand';
import { AskKapelkaUseCase, QuestionAnswerer } from '../src/modules/transaction/application/askKapelka';
import { AssistantCommands } from '../src/modules/transaction/application/assistantCommands';
import { PeriodTotalsService } from '../src/modules/transaction/application/periodTotalsService';
import { AssistantTurn } from '../src/modules/transaction/domain/assistantCommand';
import { Transaction } from '../src/modules/transaction/domain/transactionEntity';
import { TransactionRepository } from '../src/modules/transaction/domain/transactionRepository';
import { ResultHelper } from '../src/shared/domain/types/Result';
import { AssistantButtons, assistantKeyboard } from '../src/delivery/messaging/telegram/handlers/assistantHandlers';

/** #896: a phrase in the input — on Home, in the bot — that is a command over past records goes to the assistant. */
describe('commands over past records in the input (#896)', () => {
  it('reads the imperative and «не 18, а 22» as a command; a record to write stays one', () => {
    for (const phrase of [
      'удали вчерашнее такси', 'Поправь кофе на 28 тысяч', 'исправьте сумму', 'убери обед', 'сотри дубль',
      'поменяй категорию на еду', 'перенеси на вчера', 'вчерашнее такси было не 18, а 22 тысячи', 'кофе не 25к а 30к',
      'на самом деле было 35', 'Удалить запись про такси',
    ]) expect([phrase, looksLikeRecordCommand(phrase)]).toEqual([phrase, true]);
    for (const phrase of [
      'такси 18к', 'поменял масло 300к', 'удалил приложение и купил кофе 25к', 'исправление зубов 500к', 'неделя 100к',
      'обед 45000', 'уборка 200 тысяч', 'не забыть: кофе 25к',
    ]) expect([phrase, looksLikeRecordCommand(phrase)]).toEqual([phrase, false]);
  });

  describe('the capture', () => {
    const reply: CaptureAssistantReply = { answer: 'Удалить «такси · 18 000 сум · вчера»?', confirm: { label: 'Удалить', action: { kind: 'delete', ids: ['r1'] } } };
    const parser = () => ({ execute: jest.fn().mockResolvedValue({ text: '', transactions: [] }) }) as unknown as ProcessTextInputUseCase;

    it('answers a command with the assistant and writes nothing; old clients read the answer in the ack', async () => {
      const useCase = parser();
      const commands: CaptureCommands = { command: jest.fn().mockResolvedValue(ResultHelper.success({ ...reply, asOf: '2026-12-08' })) };
      const result = await new QuickCaptureService(useCase, undefined, undefined, undefined, undefined, undefined, commands)
        .capture({ text: ' удали вчерашнее такси ', userId: 'u1', source: 'miniapp' });

      expect(commands.command).toHaveBeenCalledWith({ userId: 'u1', text: 'удали вчерашнее такси' });
      expect(useCase.execute).not.toHaveBeenCalled();
      expect(result).toMatchObject({ status: 'no_transaction', transactions: [], assistant: reply, ack: { title: reply.answer, actions: [] } });
      expect(result.assistant).not.toHaveProperty('asOf');
    });

    it('writes the phrase when the assistant says it is not a command', async () => {
      const useCase = parser();
      const commands: CaptureCommands = { command: jest.fn().mockResolvedValue(ResultHelper.success(null)) };
      const result = await new QuickCaptureService(useCase, undefined, undefined, undefined, undefined, undefined, commands)
        .capture({ text: 'поменяй масло 300к', userId: 'u1' });
      expect(useCase.execute).toHaveBeenCalled();
      expect(result.assistant).toBeUndefined();
    });
  });

  describe('the assistant, asked by the capture', () => {
    const records: Transaction[] = [{
      id: 'r1', date: '2026-12-07', amount: 18000, amountMinor: 1_800_000, category: 'Транспорт', description: 'такси',
      type: 'expense', semanticType: 'expense', userId: 'u1', currency: 'UZS',
    }];
    const repository = { getByUserIdAndDateRange: async () => records } as unknown as TransactionRepository;
    const now = () => new Date('2026-12-08T08:00:00Z');
    const askWith = (turn: AssistantTurn, list = repository) => {
      const answerer: QuestionAnswerer & { calls: number } = { calls: 0, assist: async () => { answerer.calls += 1; return turn; } };
      return { answerer, ask: new AskKapelkaUseCase(list, new PeriodTotalsService(), answerer, new AssistantCommands(list, {} as never, {} as never, {} as never), now) };
    };

    it('runs a command', async () => {
      const { ask } = askWith({ kind: 'delete', target: { from: '2026-12-07', to: '2026-12-07', words: ['такси'] } });
      const result = await ask.command({ userId: 'u1', text: 'удали вчерашнее такси' });
      expect(result).toEqual({ success: true, data: expect.objectContaining({ confirm: { label: 'Удалить', action: { kind: 'delete', ids: ['r1'] } } }) });
    });

    it('is null without asking the AI for a phrase that does not read as a command, or without records', async () => {
      const plain = askWith({ kind: 'answer', text: '…' });
      expect(await plain.ask.command({ userId: 'u1', text: 'такси 18к' })).toEqual({ success: true, data: null });
      const empty = askWith({ kind: 'answer', text: '…' }, { getByUserIdAndDateRange: async () => [] } as unknown as TransactionRepository);
      expect(await empty.ask.command({ userId: 'u1', text: 'удали такси' })).toEqual({ success: true, data: null });
      expect(plain.answerer.calls + empty.answerer.calls).toBe(0);
    });

    it('is null when the AI answers it as text: the phrase is a record to write', async () => {
      const { ask, answerer } = askWith({ kind: 'answer', text: 'Это новая трата.' });
      expect(await ask.command({ userId: 'u1', text: 'замени масло 300к' })).toEqual({ success: true, data: null });
      expect(answerer.calls).toBe(1);
    });
  });

  describe('the bot’s buttons', () => {
    it('keep the action behind a short token, for its user only, for a day', () => {
      let clock = 0;
      const buttons = new AssistantButtons(() => clock);
      const token = buttons.keep('u1', { kind: 'delete', ids: ['r1'] });
      expect(`ast:${token}`.length).toBeLessThanOrEqual(64);
      expect(buttons.take(token, 'u2')).toBeNull();
      expect(buttons.take(token, 'u1')).toEqual({ kind: 'delete', ids: ['r1'] });
      clock = 25 * 60 * 60 * 1000;
      expect(buttons.take(token, 'u1')).toBeNull();
      expect(buttons.take('unknown', 'u1')).toBeNull();
    });

    it('show the choices, the confirmation or «Отменить»', () => {
      const action = { kind: 'delete' as const, ids: ['r1'] };
      expect(assistantKeyboard('u1', { choices: [{ label: 'a', action }, { label: 'b', action }] })?.inline_keyboard.map(row => row.map(b => b.text))).toEqual([['a'], ['b']]);
      expect(assistantKeyboard('u1', { confirm: { label: 'Удалить', action } })?.inline_keyboard[0][0].text).toBe('Удалить');
      expect(assistantKeyboard('u1', { done: { undo: action } })?.inline_keyboard[0][0].text).toBe('Отменить');
      expect(assistantKeyboard('u1', {})).toBeUndefined();
    });
  });
});
