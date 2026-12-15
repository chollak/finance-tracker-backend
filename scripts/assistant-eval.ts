/**
 * #896 — how the real model reads the assistant's set of phrases (`scripts/assistant-eval/phrases.json`): commands that
 * change or delete past records, and questions. Each phrase goes to the model with the app's own prompt and tools;
 * the turn it makes is compared with the expected one: kind, days, amount, words, `all`, new values.
 *
 * Costs money: one request of the model per phrase (cents for the set). Not a part of `npm run verify`; the set and
 * the scoring are checked there without the network (`tests/assistantEval.test.ts`). Prints the set's invented
 * phrases and the fields that differ — never the key.
 *
 * Usage: scripts/nvm-exec.sh npm run eval:assistant -- [--only=substring] [--answers]
 */

import './capture-eval/quietLogs';
import { AppConfig } from '../src/shared/infrastructure/config/appConfig';
import { OpenAITranscriptionService } from '../src/modules/voiceProcessing/infrastructure/openAITranscriptionService';
import { loadAssistantPhrases, turnDifferences } from './assistant-eval/score';

/** The facts as `buildAskFacts` writes them, with the balances and the salaries of #978. */
const FACTS = [
  'Сегодня 2026-12-08. Суммы — в сумах.',
  '2026-11: расходы 3 100 000 сум, доходы 13 000 000 сум, записей 96; по категориям: Еда 1 200 000, Транспорт 600 000, Связь 100 000',
  '2026-12 (по 08): расходы 2 300 000 сум, доходы 0 сум, записей 41; по категориям: Еда 900 000, Транспорт 400 000',
  'Остатки счетов сейчас: Карта TBC 3 000 000 сум; ЗП 5 000 000 сум.',
  'Уже отложено (вклад, копилка — не для трат): Вклад TBC 10 000 000 сум.',
  'Зарплаты (доходы «Зарплата» и на счёт зарплаты): 2026-10-30 9 000 000, 2026-11-13 4 000 000, 2026-11-30 9 000 000.',
  'Следующая зарплата ожидается около 2026-12-13 (через 5 дн.).',
  'Обычные траты (без регулярных платежей) за последние 90 дн.: в среднем 100 000 сум в день.',
  'Регулярные платежи до 2026-12-13: Beeline 100 000 (2026-12-10); итого 100 000 сум.',
  'Расчёт «сколько можно отложить до 2026-12-13»: на счетах в сумах (без отложенного) 8 000 000 − траты до 2026-12-13 ≈ ' +
    '600 000 (100 000 × 5 дн. + регулярные 100 000) − запас 20% 120 000 = 7 280 000; можно отложить 7 200 000 сум.',
].join('\n');
/** `--answers`: print the model's answers to the questions too, to read them. */
const SHOW_ANSWERS = process.argv.includes('--answers');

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
      if (SHOW_ANSWERS && turn.kind === 'answer') console.log(`? ${item.phrase}\n    ${turn.text}`);
      if (diff.length === 0) passed += 1;
      else console.log(`✗ ${item.phrase}\n    ${diff.join(', ')}\n    ${JSON.stringify(turn.kind === 'answer' ? { kind: 'answer', text: turn.text } : turn)}`);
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
