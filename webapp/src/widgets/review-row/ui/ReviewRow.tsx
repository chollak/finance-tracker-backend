import { Link } from 'react-router-dom';
import { useReviewCount } from '@/entities/transaction';
import { ROUTES } from '@/shared/lib/constants/routes';
import type { OpenedFromState } from '@/shared/lib/navigation';
import { cn } from '@/shared/lib/utils';
import { reviewRowTitle } from '../lib/reviewRowTitle';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';
/** «Проверить» returns to Home with «Назад», as the audit does. */
const FROM_HOME: OpenedFromState = { from: ROUTES.HOME };

/**
 * «Проверить · N» under the month tiles (#765, as Home of the iOS app): records the parse was unsure of — a large
 * amount, dollars without an account, a guessed category. The bot says «Нужно проверить в Kapelka»; here they wait. A
 * tap opens them in History; each record's sheet takes the question off with «Да, верно». Nothing when there is none.
 */
export function ReviewRow({ className }: { className?: string }) {
  const count = useReviewCount().data ?? 0;
  if (count <= 0) return null;

  return (
    <Link
      to={ROUTES.REVIEW_RECORDS}
      state={FROM_HOME}
      aria-label={`${reviewRowTitle(count)}: записи под вопросом`}
      className={cn('flex min-h-16 items-center gap-3 rounded-card bg-card py-3 pl-3 pr-3.5 text-ink', FOCUS, className)}
    >
      <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-pill bg-track text-ink">
        <svg width="20" height="20" viewBox="0 0 20 20">
          <circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <path d="M10 6v4.5" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
          <circle cx="10" cy="13.6" r="1.1" fill="currentColor" />
        </svg>
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="text-[15px] font-extrabold leading-snug">{reviewRowTitle(count)}</span>
        <span className="text-[13px] font-semibold leading-[1.3] text-ink-muted">Записи под вопросом: категория или сумма</span>
      </span>
      <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true" className="shrink-0">
        <path d="M7.5 4.5 13 10l-5.5 5.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </Link>
  );
}
