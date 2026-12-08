import { useCallback, useRef, useState } from 'react';
import { useApplyAssistant, type AssistantAction, type AssistantReply } from '@/entities/assistant';
import { askKapelka } from '../api/askApi';
import { askProblem, cleanQuestion } from './askKapelka';

export interface AskExchange {
  id: number;
  question: string;
  answer?: string;
  problem?: string;
  /**
   * A command over past records (#896): the buttons the answer offers — the records to choose from, a confirmation —
   * or «Отменить» after a change. Gone once undone: the undo is the end of it.
   */
  reply?: AssistantReply;
  /** An action of the reply is being made. */
  acting?: boolean;
}

/**
 * The questions and answers of «Спросить Kapelka» (#788) while the app is open — not kept on the device, as in iOS.
 * One question at a time; a typed question leaves the field when it goes.
 */
export function useAskKapelka() {
  const [question, setQuestion] = useState('');
  const [exchanges, setExchanges] = useState<AskExchange[]>([]);
  const [asking, setAsking] = useState(false);
  const nextId = useRef(1);
  const busy = useRef(false);
  const apply = useApplyAssistant();

  const ask = useCallback(
    (text?: string) => {
      const cleaned = cleanQuestion(text ?? question);
      if (busy.current || !cleaned) return;
      busy.current = true;
      setAsking(true);
      if (text === undefined) setQuestion('');
      const id = nextId.current++;
      setExchanges((list) => [...list, { id, question: cleaned }]);
      const settle = (patch: Partial<AskExchange>) =>
        setExchanges((list) => list.map((item) => (item.id === id ? { ...item, ...patch } : item)));
      askKapelka(cleaned)
        .then((result) => settle({ answer: result.answer, reply: result }))
        .catch((error: unknown) => settle({ problem: askProblem(error) }))
        .finally(() => {
          busy.current = false;
          setAsking(false);
        });
    },
    [question]
  );

  /** Makes an action of an answer (#896): the answer becomes what was done; an undo leaves no button behind. */
  const act = useCallback(
    async (id: number, action: AssistantAction, undoing = false) => {
      const settle = (patch: Partial<AskExchange>) =>
        setExchanges((list) => list.map((item) => (item.id === id ? { ...item, ...patch } : item)));
      settle({ acting: true });
      try {
        const result = await apply(action);
        settle({ answer: result.answer, reply: undoing ? undefined : result, acting: false });
      } catch (error) {
        settle({ problem: askProblem(error), acting: false });
      }
    },
    [apply]
  );

  return { question, setQuestion, exchanges, asking, canAsk: !asking && cleanQuestion(question) !== null, ask, act };
}
