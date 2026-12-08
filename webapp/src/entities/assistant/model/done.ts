import { showUndoToast } from '@/shared/lib/undo';
import type { AssistantAction, AssistantReply } from '../api/apply';

export const ASSISTANT = {
  title: 'Kapelka',
  failed: 'Не получилось',
  failedDetail: 'Проверьте связь и нажмите ещё раз',
} as const;

/**
 * Says what the assistant did, with «Отменить» when it can be undone (#896): the toast of every change in the Mini
 * App. A failed undo comes back with its button.
 */
export function showAssistantDone(reply: AssistantReply, apply: (action: AssistantAction) => Promise<AssistantReply>): void {
  const undo = reply.done?.undo;
  showUndoToast({
    kind: 'saved',
    title: reply.answer,
    ...(undo ? { undo: async () => { await apply(undo); } } : {}),
  });
}

