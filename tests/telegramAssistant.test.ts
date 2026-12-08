import 'reflect-metadata';
import fsPromises from 'fs/promises';
import { AppConfig } from '../src/shared/infrastructure/config/appConfig';
import { TransactionModule } from '../src/modules/transaction/transactionModule';
import { SqliteTransactionRepository } from '../src/modules/transaction/infrastructure/persistence/SqliteTransactionRepository';
import { CategoryModule } from '../src/modules/category/categoryModule';
import { SqliteCategoryRepository } from '../src/modules/category/infrastructure/SqliteCategoryRepository';
import { AccountModule } from '../src/modules/account/accountModule';
import { SqliteAccountRepository } from '../src/modules/account/infrastructure/SqliteAccountRepository';
import { SqliteAccountMoveRepository } from '../src/modules/account/infrastructure/SqliteAccountMoveRepository';
import { UserModule } from '../src/modules/user/userModule';
import { SqliteUserRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserRepository';
import { SqliteUserSettingsRepository } from '../src/modules/user/infrastructure/persistence/SqliteUserSettingsRepository';
import { BotMessageModule } from '../src/modules/botMessage/botMessageModule';
import { SqliteBotMessageRepository } from '../src/modules/botMessage/infrastructure/SqliteBotMessageRepository';
import { TranscriptionService } from '../src/modules/voiceProcessing/domain/transcriptionService';
import { ProcessTextInputUseCase } from '../src/modules/voiceProcessing/application/processTextInput';
import { ProcessVoiceInputUseCase } from '../src/modules/voiceProcessing/application/processVoiceInput';
import { QuickCaptureService } from '../src/modules/quickCapture/application/quickCaptureService';
import { AssistantTurn } from '../src/modules/transaction/domain/assistantCommand';
import { todayDateOnly, addDaysToDateOnly } from '../src/shared/domain/dates/dateOnly';
import { prepareDatabaseOnce, TestDatabase } from './helpers/testDatabase';
import { TelegramStand } from './helpers/telegramStand';

jest.mock('child_process', () => jest.requireActual('./helpers/fakeFfmpeg').childProcessWithFakeFfmpeg());
jest.mock('../src/delivery/messaging/telegram/utils/fileDownloader', () => ({
  ...jest.requireActual('../src/delivery/messaging/telegram/utils/fileDownloader'),
  downloadVoiceFile: jest.fn(async (_url: string, fileId: string) => `/tmp/voice/${fileId}.ogg`),
  cleanupFile: jest.fn(async () => undefined),
}));

/**
 * #896 in the bot: a phrase — typed or said — that is a command over past records is answered by the assistant with
 * its buttons; the press makes the action and the message says what was done, with «Отменить». The bot is the one
 * `startTelegramBot` assembles, on the stand, with a real SQLite file; the AI is faked.
 */
describe('the bot answers a command over past records (#896)', () => {
  const migrated = prepareDatabaseOnce();
  let db: TestDatabase;
  let stand: TelegramStand;
  let transactionModule: TransactionModule;
  let userModule: UserModule;
  let turn: AssistantTurn;
  const parser = { transcribe: jest.fn(), analyzeInput: jest.fn(), categoryOfMerchant: jest.fn() };
  const today = todayDateOnly();
  const yesterday = addDaysToDateOnly(today, -1);

  beforeEach(async () => {
    jest.spyOn(AppConfig, 'getWebAppUrl').mockReturnValue('https://miniapp.test');
    parser.transcribe.mockReset();
    parser.analyzeInput.mockReset();
    db = await migrated.open();
    const ds = db.dataSource;
    const categoryModule = new CategoryModule(new SqliteCategoryRepository(ds));
    const accountModule = new AccountModule(new SqliteAccountRepository(ds), undefined, new SqliteAccountMoveRepository(ds));
    transactionModule = new TransactionModule(new SqliteTransactionRepository(ds), {
      categoryResolver: categoryModule.getCatalog(),
      accountResolver: accountModule.getBook(),
      questionAnswerer: { assist: async () => turn },
    });
    userModule = new UserModule(new SqliteUserRepository(ds), new SqliteUserSettingsRepository(ds));
    const service = parser as unknown as TranscriptionService;
    const create = transactionModule.getCreateTransactionUseCase();
    const quickCapture = new QuickCaptureService(
      new ProcessTextInputUseCase(service, create), transactionModule, undefined, undefined, undefined, undefined,
      transactionModule.getAskKapelkaUseCase()
    );
    const voice = new ProcessVoiceInputUseCase(service, create);
    stand = new TelegramStand({ id: 131184740, first_name: 'Shukur' });
    stand.install();
    stand.start({
      transactionModule,
      accountModule,
      categoryModule,
      userModule,
      botMessageModule: new BotMessageModule(new SqliteBotMessageRepository(ds)),
      quickCaptureModule: { getQuickCaptureService: () => quickCapture },
      voiceModule: { getProcessVoiceInputUseCase: () => voice },
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await db.close();
  });

  async function taxiYesterday(): Promise<string> {
    const user = await userModule.getGetOrCreateUserUseCase().execute({ telegramId: '131184740' });
    const result = await transactionModule.getCreateTransactionUseCase().execute({
      date: yesterday, amount: 18000, amountMinor: 1_800_000, category: 'Транспорт', description: 'такси', type: 'expense', userId: user.id,
    });
    if (!result.success) throw result.error;
    return result.data;
  }

  const live = async (id: string) => (await transactionModule.getGetTransactionByIdUseCase().execute(id)).success;
  const lastBotMessage = () => stand.sent().slice(-1)[0].messageId;

  it('«удали вчерашнее такси»: asks with «Удалить», deletes on the press, and «Отменить» brings it back', async () => {
    const id = await taxiYesterday();
    turn = { kind: 'delete', target: { from: yesterday, to: yesterday, words: ['такси'] } };

    await stand.deliver(stand.textUpdate('удали вчерашнее такси'));
    const asked = lastBotMessage();
    expect(stand.textOf(asked)).toBe('Удалить «такси · 18 000 сум · вчера»?');
    expect(stand.labelsOf(asked)).toEqual([['Удалить']]);
    expect(parser.analyzeInput).not.toHaveBeenCalled();
    expect(await live(id)).toBe(true);

    await stand.press(asked, 'Удалить');
    expect(stand.textOf(asked)).toBe('Удалил «такси · 18 000 сум · вчера».');
    expect(await live(id)).toBe(false);

    await stand.press(asked, 'Отменить');
    expect(stand.textOf(asked)).toBe('Вернул как было.');
    expect(await live(id)).toBe(true);
  });

  it('a spoken command is the assistant’s too, and writes nothing', async () => {
    const id = await taxiYesterday();
    turn = { kind: 'change', target: { from: yesterday, to: yesterday, words: ['такси'] }, changes: { amount: 22000 } };
    jest.spyOn(fsPromises, 'access').mockResolvedValue(undefined);
    jest.spyOn(fsPromises, 'rename').mockResolvedValue(undefined);
    jest.spyOn(fsPromises, 'unlink').mockResolvedValue(undefined);
    parser.transcribe.mockResolvedValue('вчерашнее такси было не 18, а 22 тысячи');

    await stand.deliver(stand.voiceUpdate());

    expect(stand.textOf(lastBotMessage())).toBe('Поправил. такси: 18 000 сум → 22 000 сум.');
    expect(stand.labelsOf(lastBotMessage())).toEqual([['Отменить']]);
    expect(parser.analyzeInput).not.toHaveBeenCalled();
    const record = await transactionModule.getGetTransactionByIdUseCase().execute(id);
    expect(record.success && record.data.amountMinor).toBe(2_200_000);
  });

  it('a phrase that only looks like a command, and the AI answers as text, is written as a record', async () => {
    await taxiYesterday();
    turn = { kind: 'answer', text: 'Это новая трата.' };
    parser.analyzeInput.mockResolvedValue({ transactions: [{ intent: 'transaction', amount: 300000, category: 'Авто', type: 'expense', description: 'масло' }], debts: [] });

    await stand.deliver(stand.textUpdate('замени масло 300к'));

    expect(parser.analyzeInput).toHaveBeenCalled();
  });
});
