import { useState } from 'react';
import { Button } from '@/shared/ui/pastel';
import { cn } from '@/shared/lib/utils';
import type { AssistantAction, AssistantReply } from '../api/apply';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

interface AssistantButtonsProps {
  reply: AssistantReply;
  /** Makes the action; the buttons wait for it and stay pressable again if it fails. */
  onAction: (action: AssistantAction) => Promise<void>;
  inSheet?: boolean;
}

/**
 * The buttons of an assistant's reply (#896): the records to choose from, one per row, or the confirmation as the
 * main button. Nothing is changed until one is pressed.
 */
export function AssistantButtons({ reply, onAction, inSheet = true }: AssistantButtonsProps) {
  const [busy, setBusy] = useState(false);
  const run = (action: AssistantAction) => {
    if (busy) return;
    setBusy(true);
    void onAction(action).finally(() => setBusy(false));
  };

  if (reply.choices?.length) {
    return (
      <div className="flex flex-col gap-2" aria-busy={busy}>
        {reply.choices.map((choice) => (
          <button
            key={choice.label}
            type="button"
            disabled={busy}
            onClick={() => run(choice.action)}
            className={cn(
              'flex min-h-touch w-full items-center rounded-pill px-4 py-2 text-left text-[14px] font-bold text-ink',
              inSheet ? 'bg-sheet-card' : 'bg-card',
              FOCUS
            )}
          >
            {choice.label}
          </button>
        ))}
      </div>
    );
  }
  if (reply.confirm) {
    const { label, action } = reply.confirm;
    return (
      <Button inSheet={inSheet} disabled={busy} aria-busy={busy} onClick={() => run(action)}>
        {label}
      </Button>
    );
  }
  return null;
}
