import { create } from 'zustand';
import type { AssistantReply } from '../api/apply';

/**
 * The assistant's reply that waits for the person (#896): a phrase in the field on Home turned out a command that
 * asks to confirm or to choose — the sheet shows it until a button or «Закрыть».
 */
interface AssistantSheetState {
  reply: AssistantReply | null;
  open: (reply: AssistantReply) => void;
  close: () => void;
}

export const useAssistantSheet = create<AssistantSheetState>((set) => ({
  reply: null,
  open: (reply) => set({ reply }),
  close: () => set({ reply: null }),
}));
