import { describe, expect, it } from 'vitest';
import { askProblem, cleanQuestion, QUESTION_LIMIT } from './askKapelka';

describe('«Спросить Kapelka» (#788): the question and the reason there is no answer', () => {
  it('sends the question in one line, trimmed; nothing when empty or over the limit', () => {
    expect(cleanQuestion('  Сколько\n я  трачу? ')).toBe('Сколько я трачу?');
    expect(cleanQuestion('   ')).toBeNull();
    expect(cleanQuestion('а'.repeat(QUESTION_LIMIT))).toHaveLength(QUESTION_LIMIT);
    expect(cleanQuestion('а'.repeat(QUESTION_LIMIT + 1))).toBeNull();
  });

  it('says the AI questions of the day are spent on 429 AI_DAILY_LIMIT (#770)', () => {
    expect(askProblem({ statusCode: 429, code: 'AI_DAILY_LIMIT' })).toBe('Вопросы на сегодня закончились — завтра снова.');
  });

  it('tells no connection, a timeout, too many questions and a refused question apart', () => {
    expect(askProblem({ statusCode: 0 })).toMatch(/Нет связи/);
    expect(askProblem({ statusCode: 0, code: 'REQUEST_TIMEOUT' })).toMatch(/Не дождался/);
    expect(askProblem({ statusCode: 429 })).toMatch(/Слишком много вопросов/);
    expect(askProblem({ statusCode: 400 })).toMatch(/не принят/);
    expect(askProblem({ statusCode: 502 })).toMatch(/Ответа нет/);
    expect(askProblem(new Error('x'))).toMatch(/Ответа нет/);
  });
});
