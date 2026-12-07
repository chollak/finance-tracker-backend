import { useState } from 'react';
import { useIsOffline } from '@/shared/lib/offline';
import { cn } from '@/shared/lib/utils';
import { ASK } from '../model/askKapelka';
import { AskSheet } from './AskSheet';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

/**
 * «Спросить Kapelka» on Home (#788): a row like «Проверить · N» that opens the question in a bottom sheet. Without a
 * connection there is no row — the answer comes only from the server.
 */
export function AskRow({ className }: { className?: string }) {
  const offline = useIsOffline();
  const [open, setOpen] = useState(false);
  if (offline && !open) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn('flex min-h-16 w-full items-center gap-3 rounded-card bg-card py-3 pl-3 pr-3.5 text-left text-ink', FOCUS, className)}
      >
        <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-pill bg-track text-ink">
          <svg width="20" height="20" viewBox="0 0 20 20">
            <path
              d="M4 4.5h12a1.5 1.5 0 0 1 1.5 1.5v6.5A1.5 1.5 0 0 1 16 14H9l-3.5 3v-3H4a1.5 1.5 0 0 1-1.5-1.5V6A1.5 1.5 0 0 1 4 4.5Z"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinejoin="round"
            />
            <path d="M8.3 7.8a1.8 1.8 0 1 1 2.4 1.7c-.5.2-.7.5-.7 1" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            <circle cx="10" cy="12" r=".9" fill="currentColor" />
          </svg>
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <span className="text-[15px] font-extrabold leading-snug">{ASK.row}</span>
          <span className="text-[13px] font-semibold leading-[1.3] text-ink-muted">{ASK.rowDetail}</span>
        </span>
        <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true" className="shrink-0">
          <path d="M7.5 4.5 13 10l-5.5 5.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <AskSheet open={open} onOpenChange={setOpen} />
    </>
  );
}
