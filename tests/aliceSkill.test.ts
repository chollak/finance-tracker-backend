import express from 'express';
import util from 'util';
import { createAliceSkillRoutes, BalancesOf } from '../src/delivery/messaging/alice/aliceSkillRoutes';
import { accountsAsked, balanceSpeech, pluralRu, speakAmount } from '../src/delivery/messaging/alice/balanceSpeech';
import { aliceSkillAccess } from '../src/shared/domain/access/aliceSkillAccess';
import { telegramAccess } from '../src/shared/domain/access/telegramAccess';
import { AccountWithBalance } from '../src/modules/account/domain/account';
import { winstonLogger } from '../src/shared/infrastructure/logging';
import { redactText } from '../src/shared/infrastructure/logging/redact';
import { listenOnLoopback, LoopbackServer } from './helpers/testServer';

/** #914: the private Alice skill tells the owner's balances; a wrong token is 404; the phrase and sums are not logged. */

const OWNER = '900000914';
/** Made up for the tests, long and in mixed case. */
const TOKEN = 'a914Zq7Lm2Vz9Rk4Tw8Jp3Nc6Hy5Gb1Df0Su';

function account(name: string, balanceMinor: number, extra: Partial<AccountWithBalance> = {}): AccountWithBalance {
  return {
    id: name, userId: 'u', name, kind: 'card', currency: 'UZS', openingBalanceMinor: 0, openingDate: '2026-12-01',
    isHidden: false, balanceMinor, ...extra,
  } as AccountWithBalance;
}

const UZCARD = account('Uzcard', 125_000_000);
const HUMO = account('Humo', 30_000_050);
const CASH = account('Наличные', 4_100_000, { kind: 'cash' });
const USD = account('Доллары', 12_050, { kind: 'cash', currency: 'USD' });
const HIDDEN = account('Старая', 100, { isHidden: true });
const ALL = [UZCARD, HUMO, CASH, USD, HIDDEN];

describe('balance speech', () => {
  it('declines сум and доллар', () => {
    expect([1, 2, 5, 11, 21, 22, 112].map(n => pluralRu(n, 'сум', 'сума', 'сумов')))
      .toEqual(['сум', 'сума', 'сумов', 'сумов', 'сум', 'сума', 'сумов']);
    expect(speakAmount(125_000_000, 'UZS')).toEqual({ text: '1 250 000 сумов', tts: '1250000 сумов' });
    expect(speakAmount(12_050, 'USD').tts).toBe('120 долларов 50 центов');
    expect(speakAmount(-500_000, 'UZS').tts).toBe('минус 5000 сумов');
    // tiyin round to whole сум, as on Home
    expect(speakAmount(30_000_050, 'UZS').tts).toBe('300001 сум');
  });

  it('answers the account the phrase names, as written or as Alice spells it', () => {
    expect(accountsAsked('сколько на uzcard', ALL)).toEqual([UZCARD]);
    expect(accountsAsked('сколько на узкард', ALL)).toEqual([UZCARD]);
    expect(accountsAsked('а на хумо', ALL)).toEqual([HUMO]);
  });

  it('narrows to cards, cash or dollars, else every visible account', () => {
    expect(accountsAsked('сколько на карте', ALL)).toEqual([UZCARD, HUMO]);
    expect(accountsAsked('сколько наличных', ALL)).toEqual([CASH, USD]);
    expect(accountsAsked('сколько долларов', ALL)).toEqual([USD]);
    expect(accountsAsked('', ALL)).toEqual([UZCARD, HUMO, CASH, USD]);
    // «карта» without card accounts — every visible one
    expect(accountsAsked('сколько на карте', [CASH])).toEqual([CASH]);
  });

  it('with a preferred account, says only it unless the phrase names another (#916)', () => {
    expect(accountsAsked('сколько на карте', ALL, 'humo')).toEqual([HUMO]);
    expect(accountsAsked('', ALL, 'HUMO')).toEqual([HUMO]);
    expect(accountsAsked('сколько на uzcard', ALL, 'humo')).toEqual([UZCARD]);
    // a name no account holds changes nothing
    expect(accountsAsked('', ALL, 'tbc')).toEqual([UZCARD, HUMO, CASH, USD]);
  });

  it('says each account and the total in сум', () => {
    expect(balanceSpeech('сколько на карте', { accounts: ALL }).tts)
      .toBe('Uzcard - 1250000 сумов. Humo - 300001 сум. Всего 1550001 сум.');
    expect(balanceSpeech('сколько на uzcard', { accounts: ALL }).text).toBe('Uzcard — 1 250 000 сумов.');
    // no total over сум and dollars
    expect(balanceSpeech('', { accounts: ALL }).tts).not.toContain('Всего');
    expect(balanceSpeech('', { accounts: [] }).tts).toContain('нет счетов');
  });
});

describe('the skill setting', () => {
  const access = telegramAccess([OWNER]);

  it('is on with a token and an owner who has access', () => {
    expect(aliceSkillAccess({ token: TOKEN, owner: OWNER }, { production: true, access })).toMatchObject({ enabled: true, problems: [] });
    expect(aliceSkillAccess({ token: TOKEN, owner: '111' }, { production: true, access }).enabled).toBe(false);
    expect(aliceSkillAccess({ token: '', owner: OWNER }, { production: true, access })).toMatchObject({ enabled: false, problems: [] });
  });

  it('stops the production start on a short token or one without an owner', () => {
    expect(aliceSkillAccess({ token: 'short', owner: OWNER }, { production: true, access }).problems).toHaveLength(1);
    expect(aliceSkillAccess({ token: TOKEN, owner: '' }, { production: true, access }).problems).toHaveLength(1);
    expect(aliceSkillAccess({ token: 'short', owner: OWNER }, { production: false, access }).problems).toEqual([]);
  });
});

describe('POST /api/alice/:token', () => {
  let server: LoopbackServer;
  const asked: string[] = [];
  let balancesOf: BalancesOf = async telegramId => {
    asked.push(telegramId);
    return { accounts: ALL, totalMinor: 0, rate: null, missingRate: false };
  };
  const saved = { token: process.env.ALICE_SKILL_TOKEN, owner: process.env.SHORTCUT_CAPTURE_OWNER };
  const logged: string[] = [];
  const capture = (info: unknown) => logged.push(util.inspect(info, { depth: 10 }));

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/alice', createAliceSkillRoutes((id: string) => balancesOf(id), telegramAccess([OWNER])));
    server = await listenOnLoopback(app);
    winstonLogger.on('data', capture);
  });

  afterAll(async () => {
    winstonLogger.off('data', capture);
    await server.close();
    process.env.ALICE_SKILL_TOKEN = saved.token;
    process.env.SHORTCUT_CAPTURE_OWNER = saved.owner;
    if (saved.token === undefined) delete process.env.ALICE_SKILL_TOKEN;
    if (saved.owner === undefined) delete process.env.SHORTCUT_CAPTURE_OWNER;
  });

  beforeEach(() => {
    process.env.ALICE_SKILL_TOKEN = TOKEN;
    process.env.SHORTCUT_CAPTURE_OWNER = OWNER;
    asked.length = 0;
    logged.length = 0;
  });

  const post = (token: string, utterance: string) => fetch(`${server.baseUrl}/api/alice/${token}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      meta: { locale: 'ru-RU' },
      session: { new: true, session_id: 's', message_id: 0, skill_id: 'k', user: { user_id: 'y' } },
      request: { command: utterance.toLowerCase(), original_utterance: utterance, type: 'SimpleUtterance' },
      version: '1.0',
    }),
  });

  it("tells the owner's balances and ends the session", async () => {
    const res = await post(TOKEN, 'сколько на Uzcard');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      version: '1.0',
      response: { text: 'Uzcard — 1 250 000 сумов.', tts: 'Uzcard - 1250000 сумов.', end_session: true },
    });
    expect(asked).toEqual([OWNER]);
    // neither the phrase nor a sum in the log
    expect(logged.join('\n')).not.toMatch(/Uzcard|1250000|сколько/);
  });

  it('masks the token in a logged path', () => {
    expect(redactText(`POST /api/alice/${TOKEN}`)).not.toContain(TOKEN);
  });

  it('answers the ping of Yandex without reading anything', async () => {
    const res = await post(TOKEN, 'ping');
    expect((await res.json()).response.text).toBe('pong');
    expect(asked).toEqual([]);
  });

  it('is 404 for a wrong token, and while the skill is not set up', async () => {
    expect((await post('wrong', 'сколько')).status).toBe(404);
    delete process.env.ALICE_SKILL_TOKEN;
    expect((await post(TOKEN, 'сколько')).status).toBe(404);
    process.env.ALICE_SKILL_TOKEN = TOKEN;
    process.env.SHORTCUT_CAPTURE_OWNER = '111';
    expect((await post(TOKEN, 'сколько')).status).toBe(404);
    expect(asked).toEqual([]);
  });

  it('says it failed when the balances cannot be read', async () => {
    const before = balancesOf;
    balancesOf = async () => { throw new Error('busy'); };
    try {
      const body = await (await post(TOKEN, 'сколько')).json();
      expect(body.response.text).toContain('Не получилось');
    } finally {
      balancesOf = before;
    }
  });
});
