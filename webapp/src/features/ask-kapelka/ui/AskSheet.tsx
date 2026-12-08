import { useEffect, useRef } from 'react';
import { AssistantButtons, type AssistantAction } from '@/entities/assistant';
import { Button, Sheet } from '@/shared/ui/pastel';
import { cn } from '@/shared/lib/utils';
import { ASK, ASK_SUGGESTIONS, QUESTION_LIMIT } from '../model/askKapelka';
import { useAskKapelka, type AskExchange } from '../model/useAskKapelka';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

interface AskSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * «Спросить Kapelka» (#788, as iOS roadmap №9): a question in words, the AI's short answer from the server's totals of
 * the last six months. Questions to start from while nothing is asked; the field and «Спросить» are pinned at the bottom.
 * What was asked stays while the app is open.
 */
export function AskSheet({ open, onOpenChange }: AskSheetProps) {
  const { question, setQuestion, exchanges, asking, canAsk, ask, act } = useAskKapelka();
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' });
  }, [exchanges]);

  const footer = (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        ask();
      }}
    >
      <label className="flex h-button min-w-0 flex-1 items-center rounded-pill bg-sheet-card px-5 focus-within:ring-2 focus-within:ring-ink">
        <span className="sr-only">{ASK.placeholder}</span>
        <input
          type="text"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder={ASK.placeholder}
          maxLength={QUESTION_LIMIT}
          enterKeyHint="send"
          className="h-touch min-w-0 flex-1 truncate bg-transparent text-[15px] font-medium text-ink outline-none placeholder:text-ink-muted"
        />
      </label>
      <Button
        type="submit"
        variant="round"
        inSheet
        aria-label={asking ? ASK.busyLabel : ASK.send}
        aria-busy={asking}
        disabled={!canAsk}
        className={asking ? 'disabled:cursor-progress disabled:bg-primary disabled:text-on-primary' : undefined}
      >
        <SendIcon />
      </Button>
    </form>
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={ASK.row} footer={footer}>
      {exchanges.length === 0 && (
        <div className="flex flex-col gap-2">
          <p className="mx-1 mb-1 text-[14px] font-medium leading-[1.5] text-ink-muted">{ASK.intro}</p>
          {ASK_SUGGESTIONS.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              disabled={asking}
              onClick={() => ask(suggestion)}
              className={cn(
                'flex min-h-touch w-full items-center rounded-pill bg-sheet-card px-4 py-2 text-left text-[14px] font-bold text-ink',
                FOCUS
              )}
            >
              {suggestion}
            </button>
          ))}
        </div>
      )}
      {exchanges.map((exchange) => (
        <ExchangeView key={exchange.id} exchange={exchange} onAction={(action, undoing) => act(exchange.id, action, undoing)} />
      ))}
      <div ref={endRef} />
    </Sheet>
  );
}

/**
 * A question as asked, its answer in a card under it: the answer, the reason there is none, or «Считаю…». A command
 * over past records (#896) adds its buttons under the answer: the records to choose from, the confirmation, or
 * «Отменить» after a change.
 */
function ExchangeView({ exchange, onAction }: { exchange: AskExchange; onAction: (action: AssistantAction, undoing?: boolean) => Promise<void> }) {
  const reply = exchange.reply;
  return (
    <div className="flex flex-col gap-2">
      <p className="mx-1 text-[14px] font-extrabold leading-snug text-ink">{exchange.question}</p>
      <div
        role="status"
        aria-live="polite"
        className={cn(
          'whitespace-pre-line rounded-card bg-sheet-card p-4 text-[15px] font-medium leading-[1.5]',
          exchange.answer === undefined ? 'text-ink-muted' : 'text-ink'
        )}
      >
        {exchange.answer ?? exchange.problem ?? ASK.answering}
      </div>
      {reply && (reply.choices?.length || reply.confirm) ? <AssistantButtons reply={reply} onAction={(action) => onAction(action)} /> : null}
      {reply?.done && (
        <Button variant="text" className="self-start" disabled={exchange.acting} onClick={() => void onAction(reply.done!.undo, true)}>
          {ASK.undo}
        </Button>
      )}
    </div>
  );
}

function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 19V5m0 0-6 6m6-6 6 6" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
