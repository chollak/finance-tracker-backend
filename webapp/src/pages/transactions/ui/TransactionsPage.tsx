import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAccounts } from '@/entities/account';
import { findCategory, useCategories } from '@/entities/category';
import { useUsdRate } from '@/entities/rate';
import { buildRecordDays, isHistoryNarrowed, RecordDayList, useRecord, useRecordHistory } from '@/entities/transaction';
import {
  accountFilterChips,
  EMPTY_HISTORY,
  HistoryFilters,
  NOTHING_FOUND_TITLE,
  nothingFoundText,
  resultLine,
  useHistoryFilters,
} from '@/features/history-filters';
import { openRecordCategory, openRecordSheet, RecordSheet, useRecordFlash, useRecordLink } from '@/features/record-sheet';
import { ACCOUNT_PARAM, RECORD_PARAM, REVIEW_PARAM } from '@/shared/lib/constants/routes';
import { toLocalDate } from '@/shared/lib/dates';
import { BackButton, Button, EmptyState, NextPage, ReadFailed, SkeletonBlock, UndoToast } from '@/shared/ui/pastel';
import { historyFilterKey, summaryWithKept, withKeptRecord } from '../model/keptRecord';

/** «Проверить» (#765): the words of the iOS app (`HomeReview.swift`), «откройте» for its «коснитесь». */
const REVIEW_TEXT = {
  title: 'Проверить',
  hint: 'Разбор не уверен в этих записях: откройте запись, поправьте или нажмите «Да, верно».',
  doneTitle: 'Всё проверено',
  doneText: 'Здесь появятся записи под вопросом',
} as const;

/** Rows still being read: a day label and a card of grey rows (Skeleton.md), no spinner. */
function LoadingRows({ rows = 3 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-1.5" aria-hidden="true">
      <SkeletonBlock className="ml-1 h-3 w-32" />
      <div className="rounded-card bg-card px-2 py-1">
        {Array.from({ length: rows }, (_, row) => (
          <div key={row} className="flex h-row items-center gap-3 pl-1.5 pr-2">
            <SkeletonBlock className="size-10 shrink-0" />
            <div className="flex flex-1 flex-col gap-1.5">
              <SkeletonBlock className="h-3.5 w-24" />
              <SkeletonBlock className="h-3 w-36" />
            </div>
            <SkeletonBlock className="h-3.5 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}

const SEARCH_ICON = (
  <svg viewBox="0 0 20 20">
    <circle cx="9" cy="9" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
    <path d="m13.2 13.2 3.6 3.6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);

/**
 * History (FT-116, boards «История», «История · «такси» + Наличные», «История · ничего не найдено»): the search and
 * the filter chips stay on top while the records scroll under them, by day, each day with its total in сум. The
 * server searches and filters (GET /api/transactions) and pages by a cursor; the end of the list reads the next
 * page. What a search found is summed up under the chips with «Сбросить»; nothing found says what was searched and
 * resets it all. A row opens its record sheet, its category circle the choice of a category; the record just
 * changed stays in a filtered list until the filter changes. Opened from Home («Все»), «Назад» returns there.
 *
 * A record of the account screen opens here (FT-118, design-system «Экран счёта»): `?account=` starts History with
 * that account's chip on, `?record=` opens the record's sheet, and the record is kept in the list as one opened from
 * a row. «Назад» returns to the account screen.
 *
 * «Проверить» (#765, as in the iOS app): `?review=` opens only the records the parse was unsure of, from Home's row
 * «Проверить · N», without the search and the chips. A record's sheet says why and takes the question off with «Да,
 * верно»; the list is read again and the record goes.
 */
export function TransactionsPage() {
  const [params] = useSearchParams();
  const [link] = useState(() => ({
    accountId: params.get(ACCOUNT_PARAM),
    recordId: params.get(RECORD_PARAM),
    review: params.get(REVIEW_PARAM) !== null,
  }));
  const filters = useHistoryFilters({ accountId: link.accountId });
  const { review } = link;
  const query = review ? { ...filters.query, needsReview: true } : filters.query;
  const history = useRecordHistory(query);
  const categories = useCategories();
  const accounts = useAccounts();
  const rate = useUsdRate();
  const flashId = useRecordFlash();
  const [today] = useState(() => toLocalDate(new Date()));

  // The record whose row was opened, kept in the list it was opened from «пока фильтр не поменяют» (FilterChips.md):
  // any change of the search or a chip forgets it, a change made and then undone too
  const filterKey = historyFilterKey(query);
  const [kept, setKept] = useState<{ id: string; filterKey: string } | null>(() => (link.recordId ? { id: link.recordId, filterKey } : null));
  useRecordLink();
  if (kept && kept.filterKey !== filterKey) setKept(null);
  const keptId = kept?.filterKey === filterKey ? kept.id : null;
  // Only as the record sheet read or saved it: a deleted record is not asked for again (and is back with «Отменить»)
  const keptRecord = useRecord(keptId, undefined, { cachedOnly: true });
  const rateMinor = rate.data?.effective?.rateMinor ?? null;

  const pages = history.data?.pages;
  const shown = pages ? withKeptRecord(pages.flatMap((page) => page.items), keptRecord.data, history.hasNextPage) : undefined;
  const items = shown?.items;
  const summary = summaryWithKept(pages?.[0]?.summary ?? null, shown?.added ?? null, rateMinor);
  const allAccounts = accounts.data?.accounts ?? [];
  const accountName = (id: string | undefined) => allAccounts.find((account) => account.id === id)?.name;
  const narrowed = isHistoryNarrowed(query);

  const days = items
    ? buildRecordDays(items, {
        today,
        categoryOf: (record) => findCategory(categories.data, record.categoryId),
        accountOf: (record) => accountName(record.accountId),
        datedLabels: true,
        dayTotals: { rateMinor, lastDayComplete: !history.hasNextPage },
      })
    : undefined;

  const seed = (id: string) => items?.find((record) => record.id === id);
  const open = (id: string, view: 'sheet' | 'category') => {
    setKept({ id, filterKey });
    if (view === 'sheet') openRecordSheet(id, seed(id));
    else openRecordCategory(id, seed(id));
  };

  let content;
  if (!days) {
    content = history.isError ? (
      <ReadFailed text="Не удалось загрузить операции." onRetry={() => void history.refetch()} error={history.error} retrying={history.isFetching} />
    ) : (
      <>
        <LoadingRows />
        <LoadingRows rows={2} />
        <span className="sr-only" role="status">
          Загружаем операции…
        </span>
      </>
    );
  } else if (days.length === 0) {
    content = review ? (
      <EmptyState icon={SEARCH_ICON} title={REVIEW_TEXT.doneTitle} text={REVIEW_TEXT.doneText} />
    ) : narrowed ? (
      <EmptyState
        icon={SEARCH_ICON}
        title={NOTHING_FOUND_TITLE}
        text={nothingFoundText({
          text: query.text,
          category: findCategory(categories.data, query.categoryId ?? undefined)?.name ?? null,
          account: accountName(query.accountId ?? undefined) ?? null,
          type: query.type,
        })}
        action={
          <Button onClick={filters.reset} className="mt-2 h-key w-auto px-[22px] text-[15px]">
            Сбросить поиск и фильтры
          </Button>
        }
      />
    ) : (
      <EmptyState icon={SEARCH_ICON} title={EMPTY_HISTORY.title} text={EMPTY_HISTORY.text} />
    );
  } else {
    content = (
      <>
        <RecordDayList
          days={days}
          variant="history"
          onOpen={(id) => open(id, 'sheet')}
          onCategory={(id) => open(id, 'category')}
          flashId={flashId}
        />
        {history.hasNextPage &&
          (history.isFetchNextPageError ? (
            <ReadFailed text="Не удалось загрузить следующие операции." onRetry={() => void history.fetchNextPage()} error={history.error} retrying={history.isFetchingNextPage} />
          ) : history.isFetchingNextPage ? (
            <LoadingRows rows={2} />
          ) : (
            <NextPage onLoad={() => void history.fetchNextPage()} />
          ))}
      </>
    );
  }

  return (
    <div className="mx-auto w-full max-w-3xl pb-8 text-ink">
      {/* The search and the chips stay on top while the records scroll under them (board «История») */}
      <div className="sticky top-0 z-10 flex flex-col gap-3 bg-bg px-4 pb-2 pt-2">
        <header className="flex h-key items-center gap-3">
          <BackButton />
          <h1 className="type-section text-ink">{review ? REVIEW_TEXT.title : 'История'}</h1>
        </header>
        {review ? (
          <p className="px-1 text-[14px] font-semibold leading-snug text-ink-muted">{REVIEW_TEXT.hint}</p>
        ) : (
          <HistoryFilters
            filters={filters}
            categories={categories.data}
            accounts={accountFilterChips(allAccounts, query.accountId)}
            result={narrowed && summary && summary.count > 0 ? resultLine(summary) : null}
          />
        )}
      </div>

      <div className="flex flex-col gap-4 px-4 pt-2">{content}</div>

      {/* A row opens the record sheet; its «Удалено» and «Категория изменена» show at the bottom edge (Toast.md) */}
      <RecordSheet />
      <UndoToast />
    </div>
  );
}
