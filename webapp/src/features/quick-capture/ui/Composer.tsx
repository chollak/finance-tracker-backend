import { useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAccounts } from '@/entities/account';
import { AssistantSheet } from '@/entities/assistant';
import { useCategories } from '@/entities/category';
import { useSettings } from '@/entities/settings';
import { useFrequentRecords } from '@/entities/transaction';
import { ROUTES } from '@/shared/lib/constants/routes';
import type { OpenedFromState } from '@/shared/lib/navigation';
import { useIsOffline } from '@/shared/lib/offline';
import { showUndoToast } from '@/shared/lib/undo';
import { useQuickChip } from '../api/useQuickChip';
import { useSendCapture } from '../api/useSendCapture';
import { RECEIPT_NOT_YET, type CaptureNotice } from '../model/captureNotices';
import { useCaptureStore } from '../model/captureStore';
import { quickChips } from '../model/quickChips';
import { ComposerView } from './ComposerView';

const notify = (notice: CaptureNotice) => showUndoToast({ kind: 'info', title: notice.title, detail: notice.detail });

/**
 * The composer at the bottom of Home (FT-114, Composer.md): quick chips that write in one tap, the field
 * whose text goes to recognition and then to the review of its records, «Ввести вручную». There is no microphone:
 * voice is in the bot and the iOS app and will not come to the Mini App (FT-117 dropped, #314); the empty field's round
 * button puts the cursor in the field. The camera says honestly that receipts are not here yet, until FT-135.
 *
 * Without a connection (FT-129) the chips, the field and «Ввести вручную» write on the device; the camera opens its
 * screen «Чек читается только со связью».
 */
export function Composer() {
  const offline = useIsOffline();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const openedFrom: OpenedFromState = { from: pathname };
  const draft = useCaptureStore((state) => state.draft);
  const setDraft = useCaptureStore((state) => state.setDraft);
  const frequent = useFrequentRecords();
  const categories = useCategories();
  const accounts = useAccounts();
  const settings = useSettings();
  const { send, isPending } = useSendCapture();
  const { write } = useQuickChip();
  const field = useRef<HTMLInputElement>(null);

  const sendDraft = async () => {
    // The wait ran out and the phrase is still there (FT-146): back to the field, ready to send again
    if ((await send(draft)) === 'timed-out') field.current?.focus();
  };

  // A failed read of the frequent records falls back to the starters
  const frequentRecords = frequent.isError ? [] : frequent.data;
  const chips = quickChips({
    frequent: categories.data ? frequentRecords : undefined,
    categories: categories.data ?? [],
    accounts: accounts.data?.accounts ?? [],
    defaultAccountId: settings.data?.defaultAccountId,
  });

  return (
    <>
    <ComposerView
      chips={chips}
      text={draft}
      sending={isPending}
      inputRef={field}
      onText={setDraft}
      onSend={() => void sendDraft()}
      onChip={(chip) => void write(chip)}
      onFocusField={() => field.current?.focus()}
      onCamera={() => (offline ? navigate(ROUTES.RECEIPT_OFFLINE, { state: openedFrom }) : notify(RECEIPT_NOT_YET))}
      offline={offline}
    />
    {/* A command over past records that asks to confirm or to choose (#896) */}
    <AssistantSheet />
    </>
  );
}
