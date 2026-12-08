import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiClient, type ApiSchema } from '@/shared/api';
import { API_ENDPOINTS } from '@/shared/lib/constants/routes';
import { refreshAfterRecordsChanged } from '@/entities/transaction';
import { useUserStore } from '@/entities/user/model/store';

/** A step the assistant offers or made (#896): sent back as it came, never read by the Mini App. */
export type AssistantAction = ApiSchema<'AssistantAction'>;
/** The assistant's reply: its text and the buttons it offers — the choices, a confirmation or «Отменить». */
export type AssistantReply = ApiSchema<'CaptureAssistantReply'>;

/** POST /api/ask/apply {action}: the server checks the action again and makes it; the answer says what was done. */
export async function applyAssistantAction(action: AssistantAction): Promise<AssistantReply> {
  const response = await apiClient.post<AssistantReply>(API_ENDPOINTS.ASK_APPLY, { action });
  if (!response.data) throw { message: 'No answer', statusCode: 502 };
  return response.data;
}

/** Makes an action and reads again everything a changed or deleted record moves: balances, tiles, lists. */
export function useApplyAssistant() {
  const queryClient = useQueryClient();
  const userId = useUserStore((state) => state.userId);
  return useCallback(
    async (action: AssistantAction): Promise<AssistantReply> => {
      const reply = await applyAssistantAction(action);
      if (userId) refreshAfterRecordsChanged(queryClient, userId);
      return reply;
    },
    [queryClient, userId]
  );
}
