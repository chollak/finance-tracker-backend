import fs from 'fs';
import path from 'path';
import { AssistantTurn, RecordChanges, RecordTarget } from '../../src/modules/transaction/domain/assistantCommand';

/** One phrase of the assistant's set (#896) and what the model should make of it. */
export interface AssistantPhrase {
  phrase: string;
  expect:
    /** `mentions`: one of them must stand in the answer, spaces aside («7 200 000», «7,2 млн») (#978). */
    | { kind: 'answer'; mentions?: string[] }
    | { kind: 'change'; target: RecordTarget; changes: RecordChanges }
    | { kind: 'delete'; target: RecordTarget };
}

export interface AssistantPhraseSet {
  today: string;
  phrases: AssistantPhrase[];
}

export function loadAssistantPhrases(file = path.join(__dirname, 'phrases.json')): AssistantPhraseSet {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as AssistantPhraseSet;
}

function lower(text: string): string {
  return text.toLowerCase().replace(/ё/g, 'е');
}

/**
 * How the model's turn differs from the expected one: field names, empty when it reads right. Words are alternatives:
 * one expected word found in one of the model's is enough. A category or a note is compared by its stem. A period
 * ending after `today` counts as ending today.
 */
export function turnDifferences(expected: AssistantPhrase['expect'], got: AssistantTurn, today?: string): string[] {
  if (expected.kind !== got.kind) return [`kind ${got.kind}`];
  if (expected.kind === 'answer' && got.kind === 'answer') {
    const flat = (text: string) => lower(text).replace(/\s+/g, '');
    const mentions = expected.mentions ?? [];
    return mentions.length === 0 || mentions.some(mention => flat(got.text).includes(flat(mention))) ? [] : ['mentions'];
  }
  if (expected.kind === 'answer' || got.kind === 'answer') return [];
  const out: string[] = [];
  const target = got.target;
  if ((expected.target.from ?? null) !== (target.from ?? null)) out.push('from');
  // A period to its end («за декабрь» to 31.12) finds what one to today does: no record is dated after today
  const to = today && target.to && target.to > today ? today : target.to;
  if ((expected.target.to ?? null) !== (to ?? null)) out.push('to');
  if ((expected.target.amount ?? null) !== (target.amount ?? null)) out.push('amount');
  if ((expected.target.all ?? false) !== (target.all ?? false)) out.push('all');
  if (expected.target.words) {
    const words = (target.words ?? []).map(lower);
    if (!expected.target.words.some(word => words.some(given => given.includes(lower(word))))) out.push('words');
  }
  if (expected.kind === 'change' && got.kind === 'change') {
    const changes = got.changes as Record<string, unknown>;
    for (const [key, value] of Object.entries(expected.changes)) {
      const given = changes[key];
      const same = typeof value === 'string' && typeof given === 'string' ? lower(given).includes(lower(value)) : given === value;
      if (!same) out.push(`changes.${key}`);
    }
  }
  return out;
}
