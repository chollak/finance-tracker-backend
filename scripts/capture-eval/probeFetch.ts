import { CAPTURE_ANSWER_FORMAT } from './answerSchema';

/** How the request to the model is changed for a trial; nothing changed when empty. */
export interface RequestTrial {
  temperature?: number;
  /** The strict JSON schema of the answer instead of `json_object`. */
  schema?: boolean;
}

type Fetch = typeof globalThis.fetch;

/** Time and tokens of the answered requests of a whole run (#694): to compare models by speed and price, not only by reading. */
export interface RequestStats {
  durationsMs: number[];
  promptTokens: number;
  completionTokens: number;
  /** Part of `completionTokens` the model spent reasoning; zero for a model that does not reason. */
  reasoningTokens: number;
}

export function emptyRequestStats(): RequestStats {
  return { durationsMs: [], promptTokens: 0, completionTokens: 0, reasoningTokens: 0 };
}

interface ChatAnswer {
  choices?: Array<{ message?: { content?: string } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
}

/** «медиана 1,2 с, p90 2,4 с; на запрос: вход 1450, выход 60 (рассуждение 0) токенов» — or nothing without requests. */
export function describeRequestStats(stats: RequestStats): string | undefined {
  const count = stats.durationsMs.length;
  if (count === 0) return undefined;
  const sorted = [...stats.durationsMs].sort((a, b) => a - b);
  const at = (share: number) => sorted[Math.min(count - 1, Math.ceil(share * count) - 1)];
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1).replace('.', ',')} с`;
  const per = (total: number) => Math.round(total / count);
  return `задержка: медиана ${seconds(at(0.5))}, p90 ${seconds(at(0.9))}; на запрос: вход ${per(stats.promptTokens)}, ` +
    `выход ${per(stats.completionTokens)} (рассуждение ${per(stats.reasoningTokens)}) токенов; запросов ${count}`;
}

/** What one capture asked the model and got: for the report, never printed with a key — a request's headers stay here. */
export interface Probe {
  fetch: Fetch;
  /** Requests sent. Zero: a text fast path read the phrase. */
  calls: number;
  /** The content of the last answer, as the model wrote it. */
  answer?: string;
  /** The model did not answer: an HTTP status that is no 2xx, or the request never got through. */
  failure?: string;
}

/**
 * A `fetch` for one capture, given to `OpenAITranscriptionService`: sends the request as the service built it — or
 * with the trial's `temperature` and answer schema in its body — and keeps what came back. The service's own code is
 * not touched, so a trial is the production request plus exactly the parameters named.
 */
export function probeFetch(trial: RequestTrial = {}, send: Fetch = globalThis.fetch, stats?: RequestStats): Probe {
  const probe: Probe = {
    calls: 0,
    fetch: async (input, init) => {
      probe.calls += 1;
      try {
        const started = Date.now();
        const response = await send(input, { ...init, body: trialBody(init?.body, trial) });
        if (!response.ok) {
          probe.failure = `HTTP ${response.status}`;
          return response;
        }
        const body = await response.clone().json() as ChatAnswer;
        if (stats) {
          stats.durationsMs.push(Date.now() - started);
          stats.promptTokens += body.usage?.prompt_tokens ?? 0;
          stats.completionTokens += body.usage?.completion_tokens ?? 0;
          stats.reasoningTokens += body.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
        }
        probe.answer = body.choices?.[0]?.message?.content ?? undefined;
        probe.failure = undefined;
        return response;
      } catch (error) {
        probe.failure = `нет соединения${error instanceof Error ? `, ${error.name}` : ''}`;
        throw error;
      }
    },
  };
  return probe;
}

function trialBody(body: BodyInit | null | undefined, trial: RequestTrial): BodyInit | null | undefined {
  if (typeof body !== 'string' || (trial.temperature === undefined && !trial.schema)) return body;
  const request = JSON.parse(body);
  return JSON.stringify({
    ...request,
    ...(trial.temperature === undefined ? {} : { temperature: trial.temperature }),
    ...(trial.schema ? { response_format: CAPTURE_ANSWER_FORMAT } : {}),
  });
}
