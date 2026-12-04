import fs from 'fs';
import path from 'path';
import { StatementImportModule } from '../src/modules/statementImport/statementImportModule';
import {
  createStatementRoutes,
  STATEMENT_BODY_LIMIT_BYTES,
} from '../src/modules/statementImport/presentation/statementController';
import { startTestServer, TestServer } from './helpers/testServer';
import { RECEIPT_TEXT_MAX_LENGTH } from '../src/modules/statementImport/domain/receipts/parseReceipt';
import { RECEIPTS } from './fixtures/receipts';

/**
 * #624: `POST /api/statements/parse` — the body is the statement file itself, up to 5 MB on this route only; the
 * answer is the operations and the rows not read. Signed in as everywhere; the Shortcut's token does not sign in here.
 */

const FIXTURES = path.join(__dirname, 'fixtures', 'statements');
/** fetch takes bytes as a Uint8Array, not a Buffer (its types). */
const bytes = (buffer: Buffer) => new Uint8Array(buffer);
const fixture = (name: string) => fs.readFileSync(path.join(FIXTURES, name));
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const TELEGRAM_ID = 597843119;

describe('POST /api/statements/parse (#624)', () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer({ '/statements': createStatementRoutes(StatementImportModule.create()) });
  });

  afterAll(async () => {
    await server.close();
  });

  async function send(body: Buffer | string, headers: Record<string, string> = {}) {
    const res = await fetch(`${server.baseUrl}/api/statements/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Dev-User-Id': String(TELEGRAM_ID), ...headers },
      body: typeof body === 'string' ? body : bytes(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  it('answers the operations of a TBC statement and the rows it could not read', async () => {
    const res = await send(fixture('tbc-statement.xlsx'));
    expect(res.status).toBe(200);
    expect(res.body.data.source).toBe('tbc');
    expect(res.body.data.operations).toHaveLength(13);
    expect(res.body.data.operations[0]).toMatchObject({
      source: 'tbc', externalId: 'tbc:4000000001', cardLast4: '0042', occurredAt: '2026-11-08T08:02:00+05:00', amountMinor: 170000, currency: 'UZS',
      direction: 'debit', kind: 'purchase', merchant: 'DEMO METRO', pending: false,
    });
    expect(res.body.data.warnings).toEqual([{ row: 19, code: 'no_date' }]);
  });

  it('takes the xlsx content type too, and tells a Payme export by its content', async () => {
    const res = await send(fixture('payme-cheques.xlsx'), { 'Content-Type': XLSX });
    expect(res.status).toBe(200);
    expect(res.body.data.source).toBe('payme');
    expect(res.body.data.operations).toHaveLength(5);
  });

  it('refuses a workbook it does not know and a file that is not one with 400 and the reason', async () => {
    const unknown = await send(fixture('unknown-workbook.xlsx'));
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toMatchObject({ code: 'STATEMENT_UNREADABLE', context: { reason: 'unknown_format' } });

    const csv = await send('Дата;Сумма\n01.11.2026;100\n');
    expect(csv.status).toBe(400);
    expect(csv.body.error).toMatchObject({ code: 'STATEMENT_UNREADABLE', context: { reason: 'not_xlsx' } });
  });

  it('refuses a body that is not the file', async () => {
    const res = await send(JSON.stringify({ file: 'x' }), { 'Content-Type': 'application/json' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('reads 5 MB, not a byte more: 413', async () => {
    const atLimit = await send(Buffer.alloc(STATEMENT_BODY_LIMIT_BYTES, 1));
    expect(atLimit.status).toBe(400);
    const over = await send(Buffer.alloc(STATEMENT_BODY_LIMIT_BYTES + 1, 1));
    expect(over.status).toBe(413);
    expect(over.body.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('without a sign-in is 401, and the Shortcut token is no sign-in here', async () => {
    const anonymous = await fetch(`${server.baseUrl}/api/statements/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: bytes(fixture('tbc-statement.xlsx')),
    });
    expect(anonymous.status).toBe(401);

    const byToken = await fetch(`${server.baseUrl}/api/statements/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Shortcut-Capture-Token': 'x'.repeat(40) },
      body: bytes(fixture('tbc-statement.xlsx')),
    });
    expect(byToken.status).toBe(401);
  });

  it('signs in before the body is read: over 5 MB without a sign-in is 401, not 413', async () => {
    const res = await fetch(`${server.baseUrl}/api/statements/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new Uint8Array(STATEMENT_BODY_LIMIT_BYTES + 1),
    });
    expect(res.status).toBe(401);
  });
});

describe('POST /api/statements/receipt (#629)', () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer({ '/statements': createStatementRoutes(StatementImportModule.create()) });
  });

  afterAll(async () => {
    await server.close();
  });

  async function send(body: unknown, signedIn = true) {
    const res = await fetch(`${server.baseUrl}/api/statements/receipt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(signedIn ? { 'X-Dev-User-Id': String(TELEGRAM_ID) } : {}) },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  it("answers the receipt's operations as a statement's: the review and the commit take them", async () => {
    const res = await send({ text: RECEIPTS.alifTransfer, fileName: 'receipt.jpg' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ source: 'receipt', bank: 'alif', warnings: [] });
    expect(res.body.data.operations.map((op: { externalId: string }) => op.externalId)).toEqual([
      'receipt:alif:123456789012', 'receipt:alif:123456789012:to',
    ]);
  });

  it('refuses a receipt it does not know or cannot read whole, with the reason', async () => {
    const unknown = await send({ text: 'Кассовый чек\nИтого 5 000' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toMatchObject({ code: 'STATEMENT_UNREADABLE', context: { reason: 'unknown_format' } });
    const incomplete = await send({ text: 'Платёжная организация АО "Payme"\nНомер квитанции 1' });
    expect(incomplete.body.error).toMatchObject({ code: 'STATEMENT_UNREADABLE', context: { reason: 'incomplete' } });
  });

  it('refuses a body that is not a text of a receipt', async () => {
    for (const body of [{}, { text: '' }, { text: 'x'.repeat(RECEIPT_TEXT_MAX_LENGTH + 1) }, { text: 'x', fileName: 5 }]) {
      const res = await send(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('signs in as everywhere: without a sign-in 401', async () => {
    const res = await send({ text: RECEIPTS.alifTransfer }, false);
    expect(res.status).toBe(401);
  });
});
