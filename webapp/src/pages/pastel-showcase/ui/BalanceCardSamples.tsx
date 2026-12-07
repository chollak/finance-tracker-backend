import { lazy, Suspense, useState } from 'react';
import type { AccountsOverview } from '@/entities/account';
import type { PeriodTotals } from '@/entities/transaction';
import { toLocalDate } from '@/shared/lib/dates';
import { cn } from '@/shared/lib/utils';

const TODAY = toLocalDate(new Date());

// The card comes with Home's own code (#596): imported here directly, the build gave it a file of its own,
// and Home loaded one file more for the sake of this page
const BalanceCardView = lazy(() => import('@/pages/home').then((home) => ({ default: home.BalanceCardView })));

// The board after the first launch: 1 250 000 + 3 180 000 сум + 420,00 USD at 12 650 сум
const ACCOUNTS: AccountsOverview = {
  accounts: [
    { id: 'cash', name: 'Наличные', kind: 'cash', currency: 'UZS', openingBalanceMinor: 0, openingDate: TODAY, isHidden: false, sortOrder: 10, balanceMinor: 125_000_000 },
    { id: 'card', name: 'Карта Visa', kind: 'card', currency: 'UZS', openingBalanceMinor: 0, openingDate: TODAY, isHidden: false, sortOrder: 20, balanceMinor: 318_000_000 },
    { id: 'usd', name: 'Доллары', kind: 'cash', currency: 'USD', openingBalanceMinor: 0, openingDate: TODAY, isHidden: false, sortOrder: 30, balanceMinor: 42_000 },
  ],
  totalMinor: 974_300_000,
  rate: { rateMinor: 1_265_000, source: 'cbu', date: TODAY },
  missingRate: false,
};

function monthTotals(incomeMinor: number, expenseMinor: number): PeriodTotals {
  return {
    from: TODAY,
    to: TODAY,
    incomeMinor,
    expenseMinor,
    netMinor: incomeMinor - expenseMinor,
    recordCount: 0,
    needsReview: { count: 0, totalMinor: 0 },
    excludedMovementsMinor: 0,
    usdConverted: { income: false, expense: false },
    usd: { present: false, missingRate: false, rateMinor: null },
  };
}

const SHARE = monthTotals(1_629_500_000, 768_440_000);

/** The board's accounts with the balance of «Карта Visa» and the total replaced: the edges of the card (#409). */
function withCard(balanceMinor: number, totalMinor: number): AccountsOverview {
  return {
    ...ACCOUNTS,
    accounts: ACCOUNTS.accounts.map((account) => (account.id === 'card' ? { ...account, balanceMinor } : account)),
    totalMinor,
  };
}

/** Two dollar accounts and no rate yet: nothing in сум to total (#409). */
const DOLLARS_ONLY: AccountsOverview = {
  accounts: [
    { ...ACCOUNTS.accounts[2], id: 'card', name: 'Доллары' },
    { ...ACCOUNTS.accounts[2], id: 'usd-card', name: 'Карта в долларах', kind: 'card', sortOrder: 40, balanceMinor: 125_050 },
  ],
  totalMinor: 0,
  rate: null,
  missingRate: true,
};

/**
 * Every kind of the line under the balance — a share, an overspend short and long, the hint without income —
 * and the edges of the card (#409): the longest amount of each size and the first of the next one (11, 14, 15,
 * 18 and 19 signs), a total of 19 signs, only dollar accounts without a rate.
 */
const SAMPLES: Array<{ key: string; accounts: AccountsOverview; totals: PeriodTotals; wide?: boolean }> = [
  { key: 'share', accounts: ACCOUNTS, totals: SHARE },
  { key: 'over', accounts: ACCOUNTS, totals: monthTotals(500_000_000, 625_000_000) },
  { key: 'over-long', accounts: ACCOUNTS, totals: monthTotals(100_000_000, 98_865_432_100) },
  { key: 'hint', accounts: ACCOUNTS, totals: monthTotals(0, 0) },
  // An amount is as long in any language: these keep the card's 358px when «+30%» narrows the others
  { key: 'amount-11', accounts: withCard(99_999_999_900, 974_300_000), totals: SHARE, wide: true },
  { key: 'amount-14', accounts: withCard(9_999_999_999_900, 974_300_000), totals: SHARE, wide: true },
  { key: 'amount-15', accounts: withCard(99_999_999_999_900, 974_300_000), totals: SHARE, wide: true },
  { key: 'amount-18', accounts: withCard(-999_999_999_999_900, 974_300_000), totals: SHARE, wide: true },
  { key: 'amount-19', accounts: withCard(-9_999_999_999_999_900, 974_300_000), totals: SHARE, wide: true },
  { key: 'total-19', accounts: withCard(318_000_000, 999_999_999_999_999_00), totals: SHARE },
  { key: 'dollars-only', accounts: DOLLARS_ONLY, totals: SHARE },
];

/**
 * While Home's code loads, one shape per card as tall as the card with several accounts (210px, the balance
 * block of HomeSkeleton): with `fallback={null}` the blocks below the cards jumped down when they came (#612).
 */
function CardPlaceholders({ widths }: { widths: string[] }) {
  return (
    <div data-testid="balance-card-placeholders" aria-hidden="true" className="flex flex-col gap-3">
      {widths.map((width, index) => (
        <span key={index} className={cn('block h-[210px] rounded-hero bg-primary', width)} />
      ))}
    </div>
  );
}

/**
 * The balance card of Home in its states (BalanceCard.md, #413). Its phrases come from the sums, not from
 * labels, so «+30%» narrows the card instead: a phrase 30% longer in the line's 318px of a 390px screen
 * wraps where the same phrase does in 318 / 1.3 ≈ 245px. The card is 358px wide, as on a 390px screen.
 */
export function BalanceCardSamples({ long }: { long: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const month = Number(TODAY.slice(5, 7));
  const width = (sample: (typeof SAMPLES)[number]) => (long && !sample.wide ? 'w-[285px] max-w-full' : 'w-[358px] max-w-full');
  return (
    <Suspense fallback={<CardPlaceholders widths={SAMPLES.map(width)} />}>
      <div className="flex flex-col gap-3">
        {SAMPLES.map((sample) => (
          <BalanceCardView
            key={sample.key}
            accounts={{ data: sample.accounts, isError: false }}
            totals={{ data: sample.totals, isError: false }}
            defaultAccountId="card"
            month={month}
            expanded={expanded}
            onToggle={() => setExpanded((value) => !value)}
            onRetry={() => {}}
            className={width(sample)}
          />
        ))}
      </div>
    </Suspense>
  );
}
