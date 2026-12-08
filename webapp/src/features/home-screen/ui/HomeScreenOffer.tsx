import { SquarePlus, X } from 'lucide-react';
import { useRecentRecords } from '@/entities/transaction';
import { cn } from '@/shared/lib/utils';
import { useHomeScreenOffer } from '../model/useHomeScreenOffer';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
/** The same read as «Последние операции» (RECENT_LIMIT): no request of its own. */
const RECENT = 5;

export const HOME_SCREEN_OFFER = {
  title: 'Kapelka на экран Домой',
  subtitle: 'Открывать одним касанием, без чата',
} as const;

/**
 * Home's quiet offer of the home screen icon (#836): once the user has 3 records, in Telegram 8.0 on a phone where the
 * icon can be added and is not there. A press asks Telegram; «Не сейчас» closes it for good on this device. «Ещё» keeps
 * the same action in its list.
 */
export function HomeScreenOffer({ className }: { className?: string }) {
  const records = useRecentRecords(RECENT).data?.length ?? 0;
  const offer = useHomeScreenOffer(records);
  if (!offer.show) return null;

  return (
    <div className={cn('flex min-h-16 items-center rounded-card bg-card text-ink', className)}>
      <button type="button" onClick={offer.add} className={cn('flex min-h-16 min-w-0 flex-1 items-center gap-3 rounded-card py-3 pl-3 text-left', FOCUS)}>
        <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-pill bg-track text-ink">
          <SquarePlus className="size-5" strokeWidth={1.9} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="text-[15px] font-extrabold leading-snug">{HOME_SCREEN_OFFER.title}</span>
          <span className="text-[13px] font-semibold leading-[1.3] text-ink-muted">{HOME_SCREEN_OFFER.subtitle}</span>
        </span>
      </button>
      <button
        type="button"
        onClick={offer.close}
        aria-label="Не сейчас"
        className={cn('flex size-touch shrink-0 items-center justify-center rounded-pill text-ink-muted mr-1', FOCUS)}
      >
        <X aria-hidden="true" className="size-5" strokeWidth={2} />
      </button>
    </div>
  );
}
