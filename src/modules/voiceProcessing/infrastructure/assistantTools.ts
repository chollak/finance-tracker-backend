import OpenAI from 'openai';
import { AssistantTurn, RecordChanges, RecordTarget } from '../../transaction/domain/assistantCommand';
import { isValidDateOnly } from '../../../shared/domain/dates/dateOnly';

/**
 * The tools the assistant's model may call (#896). They take what the phrase says — never record ids: the model sees
 * no records, the server finds them by the target.
 */
const TARGET_SCHEMA = {
  type: 'object',
  description: 'Какие записи имеет в виду пользователь — только то, что он сказал.',
  properties: {
    date_from: { type: 'string', description: 'Первый день поиска, YYYY-MM-DD. Если день назван — тот же, что date_to.' },
    date_to: { type: 'string', description: 'Последний день поиска, YYYY-MM-DD.' },
    amount: { type: 'number', description: 'Сумма записи СЕЙЧАС в основных единицах: «24 тысячи» = 24000, «24к» = 24000.' },
    words: {
      type: 'array', items: { type: 'string' },
      description: 'Что это было: слова из фразы (такси, кофе, Korzinka) и их близкие написания (taxi, Yandex). Без глаголов и дат.',
    },
    type: { type: 'string', enum: ['expense', 'income'], description: 'Только если ясно: расход или доход.' },
    all: { type: 'boolean', description: 'true только когда пользователь явно говорит о всех таких записях («все», «обе»).' },
  },
  additionalProperties: false,
} as const;

export const ASSISTANT_TOOLS: OpenAI.Chat.ChatCompletionTool[] = [
  {
    type: 'function',
    function: {
      name: 'change_records',
      description: 'Изменить уже записанные операции пользователя: сумму, день, заметку, категорию, расход/доход.',
      parameters: {
        type: 'object',
        properties: {
          target: TARGET_SCHEMA,
          changes: {
            type: 'object',
            description: 'Новые значения — только те, что пользователь просит поменять.',
            properties: {
              amount: {
                type: 'number',
                description: 'Новая сумма в основных единицах. «на 35» после «24 тысячи» — это 35000: тот же порядок.',
              },
              date: { type: 'string', description: 'Новый день, YYYY-MM-DD.' },
              note: { type: 'string', description: 'Новая заметка.' },
              category: { type: 'string', description: 'Новая категория — как её назвал пользователь.' },
              type: { type: 'string', enum: ['expense', 'income'] },
            },
            additionalProperties: false,
          },
        },
        required: ['target', 'changes'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_records',
      description: 'Удалить уже записанные операции пользователя.',
      parameters: {
        type: 'object',
        properties: { target: TARGET_SCHEMA },
        required: ['target'],
        additionalProperties: false,
      },
    },
  },
];

function objectOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function dayOf(value: unknown): string | undefined {
  return typeof value === 'string' && isValidDateOnly(value.trim()) ? value.trim() : undefined;
}

function positive(value: unknown): number | undefined {
  const number = typeof value === 'string' ? Number(value.replace(/\s/g, '')) : value;
  return typeof number === 'number' && Number.isFinite(number) && number > 0 ? number : undefined;
}

function typeOf(value: unknown): 'income' | 'expense' | undefined {
  return value === 'income' || value === 'expense' ? value : undefined;
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 200) : undefined;
}

/** Only the fields that are there and hold a value: `undefined` ones would read as given in a test's `toEqual`. */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;
}

function targetOf(value: unknown): RecordTarget {
  const target = objectOf(value);
  const words = Array.isArray(target.words)
    ? target.words.map(textOf).filter((word): word is string => word !== undefined).slice(0, 10)
    : [];
  return defined({
    from: dayOf(target.date_from),
    to: dayOf(target.date_to),
    amount: positive(target.amount),
    words: words.length > 0 ? words : undefined,
    type: typeOf(target.type),
    all: target.all === true ? true : undefined,
  });
}

function changesOf(value: unknown): RecordChanges {
  const changes = objectOf(value);
  return defined({
    amount: positive(changes.amount),
    date: dayOf(changes.date),
    note: textOf(changes.note),
    category: textOf(changes.category),
    type: typeOf(changes.type),
  });
}

/**
 * The turn of a model's message: its first tool call, read field by field — a value that is not what the tool says is
 * left out — or its text. Null when there is neither, or the call is of no tool the assistant has.
 */
export function assistantTurnOf(message: OpenAI.Chat.ChatCompletionMessage | undefined): AssistantTurn | null {
  const call = message?.tool_calls?.find(entry => entry.type === 'function');
  if (call && call.type === 'function') {
    let args: Record<string, unknown>;
    try {
      args = objectOf(JSON.parse(call.function.arguments));
    } catch {
      return null;
    }
    if (call.function.name === 'change_records') return { kind: 'change', target: targetOf(args.target), changes: changesOf(args.changes) };
    if (call.function.name === 'delete_records') return { kind: 'delete', target: targetOf(args.target) };
    return null;
  }
  const text = message?.content?.trim();
  return text ? { kind: 'answer', text } : null;
}
