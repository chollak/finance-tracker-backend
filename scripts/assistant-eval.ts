/**
 * #896 — how the real model reads the assistant's set of phrases (`scripts/assistant-eval/phrases.json`): commands that
 * change or delete past records, and questions. Each phrase goes to the model with the app's own prompt and tools;
 * the turn it makes is compared with the expected one: kind, days, amount, words, `all`, new values.
 *
 * Costs money: one request of the model per phrase (cents for the set). Not a part of `npm run verify`; the set and
 * the scoring are checked there without the network (`tests/assistantEval.test.ts`). Prints the set's invented
 * phrases and the fields that differ — never the key.
 *
 * Usage: scripts/nvm-exec.sh npm run eval:assistant -- [--only=substring]
 */

import './capture-eval/quietLogs';
import { AppConfig } from '../src/shared/infrastructure/config/appConfig';
import { OpenAITranscriptionService } from '../src/modules/voiceProcessing/infrastructure/openAITranscriptionService';
import { loadAssistantPhrases, turnDifferences } from './assistant-eval/score';

const FACTS = 'Сегодня 2026-12-08. Суммы — в сумах.\n2026-12 (по 08): расходы 2 300 000 сум, доходы 9 000 000 сум, записей 41; по категориям: Еда 900 000, Транспорт 400 000';

async function main(): Promise<number> {
  if (!AppConfig.OPENAI_API_KEY) {
    console.error('OPENAI_API_KEY не задан: набор нечем проверить.');
    return 2;
  }
  const only = process.argv.find(arg => arg.startsWith('--only='))?.slice(7);
  const set = loadAssistantPhrases();
  const service = new OpenAITranscriptionService();
  let passed = 0;
  const phrases = set.phrases.filter(item => !only || item.phrase.includes(only));
  for (const item of phrases) {
    try {
      const turn = await service.assist({ question: item.phrase, facts: FACTS, today: set.today });
      const diff = turnDifferences(item.expect, turn, set.today);
      if (diff.length === 0) passed += 1;
      else console.log(`✗ ${item.phrase}\n    ${diff.join(', ')}\n    ${JSON.stringify(turn.kind === 'answer' ? { kind: 'answer' } : turn)}`);
    } catch (error) {
      console.log(`✗ ${item.phrase}\n    ошибка: ${error instanceof Error ? error.message : 'unknown'}`);
    }
  }
  console.log(`\nВерно: ${passed} из ${phrases.length} (модель ${AppConfig.OPENAI_MODEL}).`);
  return passed === phrases.length ? 0 : 1;
}

if (require.main === module) {
  main().then(code => process.exit(code), () => process.exit(2));
}
