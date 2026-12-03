import { SkeletonBlock } from '@/shared/ui/pastel';

/**
 * While the record of a link is read, or the sheet's own code loads (#378), the sheet keeps the board's shape. Its own
 * file: `RecordSheet` shows it before the sheet's piece is in, so it must not bring the rest of the view along.
 */
export function RecordLoading() {
  return (
    <div aria-busy="true" className="flex flex-col gap-3">
      <SkeletonBlock className="h-12" radius="pill" />
      <SkeletonBlock className="h-[76px]" radius="card" />
      <SkeletonBlock className="h-56" radius="card" />
      <span className="sr-only">Загружаем операцию…</span>
    </div>
  );
}
