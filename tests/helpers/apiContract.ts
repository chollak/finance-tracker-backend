import fs from 'fs';
import http from 'http';
import path from 'path';
import zlib from 'zlib';
import Ajv2020, { ErrorObject, ValidateFunction } from 'ajv/dist/2020';
import { parse } from 'yaml';

/**
 * The contract test of #785: an answer of a route `docs/api/openapi.yaml` describes is checked against the schema.
 * Every server of the tests (`listenOnLoopback`, so `startTestServer` too) runs its answers through here, and
 * `tests/setup/apiContract.ts` fails the test that saw a broken one: each route test is a contract test too — a field
 * the server gains, loses or changes the type of without the schema is red.
 *
 * A route the schema does not describe yet is not checked (the schema grows a group of routes at a time, #785 п.5).
 */

const SCHEMA_FILE = path.join(__dirname, '..', '..', 'docs', 'api', 'openapi.yaml');
const SCHEMA_ID = 'kapelka-openapi';

interface Operation {
  responses?: Record<string, { $ref?: string; content?: Record<string, { schema?: unknown }> }>;
}
type PathItem = Record<string, Operation>;
interface OpenApiDocument {
  paths: Record<string, PathItem>;
  components?: { responses?: Record<string, unknown> };
}

let loaded: { document: OpenApiDocument; ajv: Ajv2020; routes: Array<{ template: string; pattern: RegExp }> } | null = null;

function load() {
  if (loaded) return loaded;
  const document = parse(fs.readFileSync(SCHEMA_FILE, 'utf8')) as OpenApiDocument;
  // `strict: false`: the OpenAPI keywords around the schemas (`paths`, `in`, `required: true` of a body) are not JSON
  // Schema; the schemas themselves are 2020-12, as OpenAPI 3.1 has them
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  ajv.addSchema(document as object, SCHEMA_ID);
  const routes = Object.keys(document.paths)
    // A literal segment before a parameter: /api/transactions/totals is found before /api/transactions/{id}
    .sort((a, b) => a.split('{').length - b.split('{').length)
    .map(template => ({
      template,
      pattern: new RegExp(`^${template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^}]+\}/g, '[^/]+')}$`),
    }));
  loaded = { document, ajv, routes };
  return loaded;
}

const pointer = (...parts: string[]) => parts.map(part => part.replace(/~/g, '~0').replace(/\//g, '~1')).join('/');

const validators = new Map<string, ValidateFunction>();

/** The schema of the answer, as a JSON pointer into the document; null when the schema does not describe it. */
function answerSchemaPointer(method: string, url: string, status: number): string | null {
  const { document, routes } = load();
  const pathname = new URL(url, 'http://localhost').pathname.replace(/\/+$/, '') || '/';
  const route = routes.find(candidate => candidate.pattern.test(pathname));
  if (!route) return null;
  const verb = method.toLowerCase();
  const operation = document.paths[route.template][verb];
  if (!operation?.responses) return null;
  const key = operation.responses[String(status)] ? String(status) : operation.responses.default ? 'default' : null;
  if (!key) throw new Error(`docs/api/openapi.yaml: ${method} ${route.template} does not describe status ${status}`);

  let base = `#/${pointer('paths', route.template, verb, 'responses', key)}`;
  let response = operation.responses[key];
  if (response.$ref) {
    const name = response.$ref.replace('#/components/responses/', '');
    base = `#/${pointer('components', 'responses', name)}`;
    response = document.components?.responses?.[name] as typeof response;
  }
  if (!response?.content?.['application/json']?.schema) return null;
  return `${base}/${pointer('content', 'application/json', 'schema')}`;
}

function describe(errors: ErrorObject[] | null | undefined): string {
  return (errors ?? [])
    .slice(0, 10)
    .map(error => `  ${error.instancePath || '(answer)'} ${error.message}${error.params && Object.keys(error.params).length ? ` ${JSON.stringify(error.params)}` : ''}`)
    .join('\n');
}

/**
 * Throws when the answer breaks the schema. `url` is the request's, query included; `body` the parsed JSON (null —
 * no body, not checked).
 */
export function checkApiContract(method: string, url: string, status: number, body: unknown): void {
  if (body === null || body === undefined) return;
  const schemaPointer = answerSchemaPointer(method, url, status);
  if (!schemaPointer) return;
  const { ajv } = load();
  let validate = validators.get(schemaPointer);
  if (!validate) {
    validate = ajv.compile({ $ref: `${SCHEMA_ID}${schemaPointer}` });
    validators.set(schemaPointer, validate);
  }
  if (!validate(body)) {
    throw new Error(
      `${method} ${url} → ${status} breaks docs/api/openapi.yaml (#785). Change the schema with the route, then ` +
        `\`npm run api:types\`:\n${describe(validate.errors)}`
    );
  }
}

const violations: string[] = [];
let ignored = false;

/**
 * For a test file whose routes answer with fakes of the use cases (`{ ok: true }` for a record): what they answer
 * says nothing of the server. Jest loads modules anew for each file, so it holds for the calling file only.
 */
export function ignoreApiContractInThisFile(): void {
  ignored = true;
}

/** The broken answers seen since the last call, emptied (tests/setup/apiContract.ts, after each test). */
export function takeContractViolations(): string[] {
  const seen = violations.splice(0, violations.length);
  return ignored ? [] : seen;
}

/** The body as the app wrote it: the API compresses an answer over 1 KB (#828). */
function decoded(body: Buffer, encoding: unknown): Buffer {
  switch (String(encoding ?? '')) {
    case 'gzip':
      return zlib.gunzipSync(body);
    case 'br':
      return zlib.brotliDecompressSync(body);
    case 'deflate':
      return zlib.inflateSync(body);
    default:
      return body;
  }
}

/**
 * Watches one answer of a test server: its JSON body, once sent, is checked against the schema; a broken one is kept
 * for `takeContractViolations` — a throw inside the server would reach no test.
 */
export function watchAnswer(req: http.IncomingMessage, res: http.ServerResponse): void {
  // As asked: Express's routers cut their mount path off `req.url`
  const method = req.method ?? 'GET';
  const url = req.url ?? '/';
  const chunks: Buffer[] = [];
  const write = res.write.bind(res) as (...args: unknown[]) => boolean;
  const end = res.end.bind(res) as (...args: unknown[]) => http.ServerResponse;
  const keep = (chunk: unknown, encoding: unknown) => {
    if (chunk === undefined || chunk === null || typeof chunk === 'function') return;
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8'));
  };
  res.write = ((chunk: unknown, ...rest: unknown[]) => {
    keep(chunk, rest[0]);
    return write(chunk, ...rest);
  }) as typeof res.write;
  res.end = ((chunk?: unknown, ...rest: unknown[]) => {
    keep(chunk, rest[0]);
    return end(chunk, ...rest);
  }) as typeof res.end;
  res.on('finish', () => {
    if (!String(res.getHeader('content-type') ?? '').includes('application/json')) return;
    try {
      const text = decoded(Buffer.concat(chunks), res.getHeader('content-encoding')).toString('utf8');
      checkApiContract(method, url, res.statusCode, text ? JSON.parse(text) : null);
    } catch (error) {
      violations.push(error instanceof Error ? error.message : String(error));
    }
  });
}

/** Throws when `value` breaks the schema `components.schemas[name]` of docs/api/openapi.yaml (the shared examples). */
export function checkAgainstSchema(name: string, value: unknown): void {
  const { ajv } = load();
  const schemaPointer = `#/${pointer('components', 'schemas', name)}`;
  let validate = validators.get(schemaPointer);
  if (!validate) {
    validate = ajv.compile({ $ref: `${SCHEMA_ID}${schemaPointer}` });
    validators.set(schemaPointer, validate);
  }
  if (!validate(value)) throw new Error(`An example of ${name} breaks docs/api/openapi.yaml (#785):\n${describe(validate.errors)}`);
}
