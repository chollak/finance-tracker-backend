/**
 * #694: OpenAI shuts gpt-4.1-mini down on 2027-01-14 and whisper-1 on 2027-02-26. The defaults are their replacements,
 * and the parsing model gets a reasoning effort — gpt-6-luna reasons at «medium» unless told otherwise; the phrase set
 * read best without (`none`). A model of the gpt-4 line does not take the parameter, so it is not sent there.
 */

type Service = typeof import('../src/modules/voiceProcessing/infrastructure/openAITranscriptionService').OpenAITranscriptionService;
type Config = typeof import('../src/shared/infrastructure/config/appConfig').AppConfig;

function load(env: Record<string, string>): { Service: Service; config: Config } {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  let Service: Service;
  let config: Config;
  jest.isolateModules(() => {
    Service = require('../src/modules/voiceProcessing/infrastructure/openAITranscriptionService').OpenAITranscriptionService;
    config = require('../src/shared/infrastructure/config/appConfig').AppConfig;
  });
  process.env = saved;
  return { Service: Service!, config: config! };
}

/** A fetch that answers every chat request with `content` and keeps the bodies sent. */
function answeringFetch(content: string) {
  const bodies: Array<Record<string, unknown>> = [];
  const fetch = jest.fn(async (_url: unknown, init?: { body?: unknown }) => {
    if (typeof init?.body === 'string') bodies.push(JSON.parse(init.body));
    return new Response(
      JSON.stringify({
        id: 'c',
        object: 'chat.completion',
        created: 0,
        model: 'm',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  });
  return { fetch, bodies };
}

describe('OpenAI models (#694)', () => {
  it('defaults to the replacements of the models OpenAI shuts down', () => {
    const { config } = load({});
    expect(config.OPENAI_MODEL).toBe('gpt-6-luna');
    expect(config.WHISPER_MODEL).toBe('gpt-transcribe');
    expect(config.OPENAI_REASONING_EFFORT).toBe('none');
  });

  it.each([
    [{ OPENAI_REASONING_EFFORT: 'low' }, 'low'],
    [{ OPENAI_REASONING_EFFORT: ' Medium ' }, 'medium'],
    [{ OPENAI_REASONING_EFFORT: '' }, 'none'],
    [{ OPENAI_REASONING_EFFORT: 'fast' }, 'none'],
  ])('reads %j as the effort «%s»', (env, effort) => {
    expect(load(env).config.OPENAI_REASONING_EFFORT).toBe(effort);
  });

  it('sends the reasoning effort with every chat request of a reasoning model', async () => {
    const { Service } = load({ OPENAI_REASONING_EFFORT: 'low' });
    const { fetch, bodies } = answeringFetch('{"transactions":[],"debts":[],"category":"Еда","answer":"ok"}');
    const service = new Service('test-api-key', { fetch: fetch as any });

    await service.analyzeInput('кофе 25к');
    await service.categoryOfMerchant('KORZINKA');
    await service.assist({ question: 'сколько на еду?', facts: 'Еда: 1', today: '2026-12-08' });

    expect(bodies).toHaveLength(3);
    for (const body of bodies) expect(body).toMatchObject({ model: 'gpt-6-luna', reasoning_effort: 'low' });
  });

  it.each(['gpt-4.1-mini', 'gpt-4o-mini'])('does not send a reasoning effort to %s, which rejects it', async (model) => {
    const { Service } = load({ OPENAI_MODEL: model });
    const { fetch, bodies } = answeringFetch('{"transactions":[],"debts":[]}');
    const service = new Service('test-api-key', { fetch: fetch as any });

    await service.analyzeInput('кофе 25к');

    expect(bodies[0]).toMatchObject({ model });
    expect(bodies[0]).not.toHaveProperty('reasoning_effort');
  });
});
