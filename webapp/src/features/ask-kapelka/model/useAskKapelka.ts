import { useCallback, useRef, useState } from 'react';
import { askKapelka } from '../api/askApi';
import { askProblem, cleanQuestion } from './askKapelka';

export interface AskExchange {
  id: number;
  question: string;
  answer?: string;
  problem?: string;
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
        .then((result) => settle({ answer: result.answer }))
        .catch((error: unknown) => settle({ problem: askProblem(error) }))
        .finally(() => {
          busy.current = false;
          setAsking(false);
        });
    },
    [question]
  );

  return { question, setQuestion, exchanges, asking, canAsk: !asking && cleanQuestion(question) !== null, ask };
}
