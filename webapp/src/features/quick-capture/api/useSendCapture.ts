import { useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { deleteMove, useAccounts } from '@/entities/account';
import { showAssistantDone, useApplyAssistant, useAssistantSheet, type AssistantReply } from '@/entities/assistant';
import { useCategories } from '@/entities/category';
import { useSettings } from '@/entities/settings';
import { refreshAfterRecordsChanged, writeOnDevice } from '@/entities/transaction';
import { useUserStore } from '@/entities/user';
import { REQUEST_TIMEOUT_CODE } from '@/shared/api';
import { ROUTES } from '@/shared/lib/constants/routes';
import { toLocalDate } from '@/shared/lib/dates';
import type { OpenedFromState } from '@/shared/lib/navigation';
import { overRecordLimit } from '@/shared/lib/money';
import { isOffline } from '@/shared/lib/offline';
import { lowerFirst } from '@/shared/lib/text';
import { PROBLEM_WINDOW_MS, showUndoToast } from '@/shared/lib/undo';
import {
  NO_DOLLAR_ACCOUNT,
  NOT_UNDERSTOOD,
  OFFLINE_NOT_UNDERSTOOD,
  notWrittenNotice,
  sendFailedNotice,
  tooLargeOnDeviceNotice,
  transfersNotice,
  withoutAmountNotice,
  type CaptureNotice,
} from '../model/captureNotices';
import { offlineRecords, parseOfflineText } from '../model/offlineText';
import { reviewSessionFrom } from '../model/captureReview';
import { useCaptureStore } from '../model/captureStore';
import { validateCaptureText } from '../model/validateCaptureText';
import { capturedRecordKeys } from './invalidation';
import { useQuickCapture } from './mutations';

function notify(notice: CaptureNotice, showMs?: number): void {
  showUndoToast({ kind: 'info', title: notice.title, detail: notice.detail, showMs });
}

/**
 * How a send ended: the review opened, the records were written on the device, a transfer between own accounts was
 * made (#763), the text stayed in the field (nothing
 * understood, or a send that failed), the wait ran out (FT-146: the composer gives the field its focus back), the
 * phrase was a command over past records that the assistant answered (#896), or nothing was sent at all.
 */
export type SendOutcome = 'review' | 'on-device' | 'transferred' | 'assistant' | 'kept' | 'timed-out' | 'skipped';

const timedOut = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === REQUEST_TIMEOUT_CODE;

/**
 * The composer's send (FT-114): the phrase goes to POST /api/quick-capture, which writes its records at once;
 * the records — one or several — open one review screen, and the field is emptied. A phrase that made
 * nothing keeps the text and says what to write; a failed send keeps it too and says why.
 *
 * Without a connection (FT-129) the phrase is read on the device — only a simple «what and how much» — and its records
 * are written there, into the outbox; the field is emptied and the toast says they go with the connection. A send
 * that got no answer keeps the text as before: its client id makes a press again safe (FT-106), where records read
 * on the device after it could duplicate what the server did get.
 */
export function useSendCapture() {
  const queryClient = useQueryClient();
  const accounts = useAccounts();
  const settings = useSettings();
  const capture = useQuickCapture();
  const userId = useUserStore((state) => state.userId);
  const userName = useUserStore((state) => state.userName);
  const categories = useCategories();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const applyAssistant = useApplyAssistant();
  // One client id per phrase as sent (FT-106): a press again after a lost answer gets the records the server
  // already wrote instead of writing them twice. A written phrase is done: the next send is a new capture.
  const attempt = useRef<{ text: string; clientId: string } | null>(null);

  const send = async (raw: string): Promise<SendOutcome> => {
    if (!userId || capture.isPending) return 'skipped';
    const validation = validateCaptureText(raw);
    if (!validation.ok) return 'skipped';

    const text = validation.text;
    if (isOffline()) return writeOffline(text, userId);
    if (attempt.current?.text !== text) attempt.current = { text, clientId: crypto.randomUUID() };

    let result;
    try {
      result = await capture.mutateAsync({ text, userId, userName: userName || undefined, clientId: attempt.current.clientId });
    } catch (error) {
      // Why it failed and what to do take two lines: they stay long enough to read (Mini App audit 2026-12)
      notify(sendFailedNotice(error), PROBLEM_WINDOW_MS);
      if (!timedOut(error)) return 'kept';
      // No answer at all: the server may have written the records anyway, and Home should show them
      for (const queryKey of capturedRecordKeys(userId)) queryClient.invalidateQueries({ queryKey });
      return 'timed-out';
    }
    attempt.current = null;

    // «удали вчерашнее такси» (#896): a command over past records — nothing written, the assistant answered
    if (result.assistant) return answerCommand(result.assistant, userId);

    const session = reviewSessionFrom(result, categories.data ?? []);
    const transfers = result.transfers ?? [];
    const moved = transfersNotice(transfers);
    if (moved && !session.items.some((item) => !item.removed)) {
      // Only a transfer between own accounts (#763): made, said like the transfer form does, «Отменить» deletes it.
      showUndoToast({
        kind: 'saved',
        ...moved,
        undo: async () => {
          for (const transfer of transfers) await deleteMove(queryClient, userId, transfer.id);
        },
      });
      useCaptureStore.getState().setDraft('');
      return 'transferred';
    }
    if (!session.items.some((item) => !item.removed)) {
      // Understood, only not written: «машина 1.2 млрд» refused (#558), «такси» without an amount (#304) — say what and
      // why; the text stays in the field to correct
      const withoutAmount = session.withoutAmount ?? [];
      notify(notWrittenNotice(session.notWritten ?? [], withoutAmount) ?? withoutAmountNotice(withoutAmount) ?? NOT_UNDERSTOOD);
      return 'kept';
    }

    const store = useCaptureStore.getState();
    store.openReview(session);
    store.setDraft('');
    const state: OpenedFromState = { from: pathname };
    navigate(ROUTES.CAPTURE_REVIEW, { state });
    return 'review';
  };

  /**
   * The assistant's reply to a command (#896): a change made says so with «Отменить»; a delete to confirm, or records
   * to choose from, open the sheet; nothing found keeps the phrase in the field to correct.
   */
  const answerCommand = (reply: AssistantReply, userId: string): SendOutcome => {
    if (reply.done) {
      refreshAfterRecordsChanged(queryClient, userId);
      showAssistantDone(reply, applyAssistant);
    } else if (reply.confirm || reply.choices?.length) {
      useAssistantSheet.getState().open(reply);
    } else {
      notify({ title: reply.answer, detail: '' });
      return 'kept';
    }
    useCaptureStore.getState().setDraft('');
    return 'assistant';
  };

  /** A simple phrase read on the device and written into the outbox (board «Главная без связи»). */
  const writeOffline = (text: string, userId: string): SendOutcome => {
    const items = parseOfflineText(text);
    if (!items) {
      notify(OFFLINE_NOT_UNDERSTOOD);
      return 'kept';
    }
    const result = offlineRecords(items, {
      categories: categories.data ?? [],
      accounts: accounts.data?.accounts ?? [],
      defaultAccountId: settings.data?.defaultAccountId,
      today: toLocalDate(new Date()),
    });
    if (!result.ok) {
      notify(NO_DOLLAR_ACCOUNT);
      return 'kept';
    }
    // #422: the server would refuse it after the connection is back — said now, and the phrase waits to be corrected
    const tooLarge = result.records.filter((record) => overRecordLimit(record.amountMinor));
    if (tooLarge.length > 0) {
      const names = tooLarge.map((record) => lowerFirst(record.note || record.categoryName));
      notify(tooLargeOnDeviceNotice(names, tooLarge.length === result.records.length) ?? NOT_UNDERSTOOD);
      return 'kept';
    }
    writeOnDevice(queryClient, userId, result.records);
    useCaptureStore.getState().setDraft('');
    return 'on-device';
  };

  return { send, isPending: capture.isPending };
}
