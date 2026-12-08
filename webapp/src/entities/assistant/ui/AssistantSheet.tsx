import { Sheet } from '@/shared/ui/pastel';
import { showUndoToast, PROBLEM_WINDOW_MS } from '@/shared/lib/undo';
import { useApplyAssistant, type AssistantAction } from '../api/apply';
import { ASSISTANT, showAssistantDone } from '../model/done';
import { useAssistantSheet } from '../model/store';
import { AssistantButtons } from './AssistantButtons';

/**
 * The sheet of an assistant's reply to a phrase written on Home (#896): «Удалить «Такси · 18 000 сум · вчера»?» with
 * its button, or the records to choose from. A press makes the action, closes the sheet and says what was done.
 */
export function AssistantSheet() {
  const reply = useAssistantSheet((state) => state.reply);
  const close = useAssistantSheet((state) => state.close);
  const apply = useApplyAssistant();

  const onAction = async (action: AssistantAction) => {
    try {
      const done = await apply(action);
      close();
      showAssistantDone(done, apply);
    } catch {
      showUndoToast({ kind: 'info', title: ASSISTANT.failed, detail: ASSISTANT.failedDetail, showMs: PROBLEM_WINDOW_MS });
    }
  };

  return (
    <Sheet
      open={reply !== null}
      onOpenChange={(open) => !open && close()}
      title={ASSISTANT.title}
      footer={reply?.confirm ? <AssistantButtons reply={reply} onAction={onAction} /> : undefined}
    >
      {reply && (
        <div className="flex flex-col gap-3">
          <p role="status" className="whitespace-pre-line rounded-card bg-sheet-card p-4 text-[15px] font-medium leading-[1.5] text-ink">
            {reply.answer}
          </p>
          {reply.choices?.length ? <AssistantButtons reply={reply} onAction={onAction} /> : null}
        </div>
      )}
    </Sheet>
  );
}
