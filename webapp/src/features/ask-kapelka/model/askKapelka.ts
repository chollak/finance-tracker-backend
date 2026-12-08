import { REQUEST_TIMEOUT_CODE } from '@/shared/api';

/** The server's limit of a question (`QUESTION_LIMIT` in askFacts.ts). */
export const QUESTION_LIMIT = 300;

/** The words of «Спросить Kapelka» (#788), the same as in the iOS app. */
export const ASK = {
  row: 'Спросить Kapelka',
  rowDetail: 'Ответ по вашим записям за полгода',
  intro: 'Спросите о своих деньгах или попросите поправить запись: «вчерашнее такси было 22 тысячи».',
  placeholder: 'Ваш вопрос',
  send: 'Спросить',
  answering: 'Считаю…',
  busyLabel: 'Kapelka отвечает',
  undo: 'Отменить',
} as const;

/** Questions to start from, as pills over the field. */
export const ASK_SUGGESTIONS = [
  'Куда ушло больше всего в этом месяце?',
  'Сколько я трачу на еду в месяц?',
  'Какой месяц был самым дорогим?',
  'Где я трачу больше обычного?',
] as const;

/** The question as it goes: spaces in one line, trimmed; null when empty or over the limit. */
export function cleanQuestion(text: string): string | null {
  const words = text.split(/\s+/).filter(Boolean).join(' ');
  return words.length === 0 || words.length > QUESTION_LIMIT ? null : words;
}

function field(error: unknown, key: 'statusCode' | 'code'): unknown {
  return error && typeof error === 'object' ? (error as Record<string, unknown>)[key] : undefined;
}

/** Why there is no answer, in words for the person. */
export function askProblem(error: unknown): string {
  // The person's AI readings for today are spent (#770): questions and phrases share them
  if (field(error, 'code') === 'AI_DAILY_LIMIT') return 'Вопросы на сегодня закончились — завтра снова.';
  if (field(error, 'code') === REQUEST_TIMEOUT_CODE) return 'Не дождался ответа — спросите ещё раз.';
  switch (field(error, 'statusCode')) {
    case 0:
      return 'Нет связи с сервером — спросите, когда связь вернётся.';
    case 400:
      return `Вопрос не принят: он пустой или длиннее ${QUESTION_LIMIT} знаков.`;
    case 401:
      return 'Нужно войти снова: закройте Kapelka и откройте заново.';
    case 429:
      return 'Слишком много вопросов подряд — попробуйте через несколько минут.';
    default:
      return 'Ответа нет — попробуйте ещё раз чуть позже.';
  }
}
