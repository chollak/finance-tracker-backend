import { useNavigate } from 'react-router-dom';
import { ROUTES } from '@/shared/lib/constants/routes';
import { useGoBack, type OpenedFromState } from '@/shared/lib/navigation';
import { ProblemScreen } from '@/shared/ui/pastel';

/** The board's icon, 24px viewBox, line 1.8: the crossed camera. */
function OfflineIcon({ path }: { path: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const SCREENS = {
  receipt: {
    icon: 'M4 8.5h3l1.5-2.5h7L17 8.5h3v10H4v-10ZM12 16a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM3 3l18 18',
    title: 'Чек читается только со связью',
    text: 'Чеки распознаются на сервере. Запишите сумму вручную — запись сохранится на этом устройстве. Когда связь вернётся, чек можно снять и дополнить им запись.',
  },
} as const;

/**
 * Receipts without a connection (FT-129, board «Чек без связи», ProblemScreen.md): a receipt is read on the server, so
 * the screen says so honestly and offers the one exit that surely works — «Ввести вручную», whose record is kept on the
 * device and sent with the connection. «Отмена» goes back. The camera of Home's composer opens it while there is no
 * connection; receipts (FT-134) will show their own screen online.
 *
 * Voice had a screen here too, «Голос работает только со связью» (`/offline-voice`). It is gone (#314): voice is in the
 * bot and the iOS app, not in the Mini App, with a connection or without, and the composer has no microphone.
 */
export function CaptureOfflinePage({ kind }: { kind: keyof typeof SCREENS }) {
  const navigate = useNavigate();
  const goBack = useGoBack();
  const screen = SCREENS[kind];
  // The manual entry takes this screen's place and returns to Home after the save
  const openedFrom: OpenedFromState = { from: ROUTES.HOME };

  return (
    <ProblemScreen
      layout="centered"
      header={
        <button
          type="button"
          onClick={goBack}
          className="flex h-touch items-center rounded-pill bg-card px-4 text-[14px] font-bold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
        >
          Отмена
        </button>
      }
      icon={<OfflineIcon path={screen.icon} />}
      title={screen.title}
      text={screen.text}
      action={{ label: 'Ввести вручную', onClick: () => navigate(ROUTES.MANUAL_ENTRY, { replace: true, state: openedFrom }) }}
    />
  );
}

export function ReceiptOfflinePage() {
  return <CaptureOfflinePage kind="receipt" />;
}
