import { lazy, Suspense, useState } from 'react';
import type { AccountsOverview } from '@/entities/account';
import type { PeriodTotals } from '@/entities/transaction';
import { toLocalDate } from '@/shared/lib/dates';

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
    usd: { present: false, missingRate: false, rateMinor: null },
  };
}

/** Every kind of the line under the balance: a share, an overspend short and long, the hint without income. */
const SAMPLES: Array<{ key: string; totals: PeriodTotals }> = [
  { key: 'share', totals: monthTotals(1_629_500_000, 768_440_000) },
  { key: 'over', totals: monthTotals(500_000_000, 625_000_000) },
  { key: 'over-long', totals: monthTotals(100_000_000, 98_865_432_100) },
  { key: 'hint', totals: monthTotals(0, 0) },
];

/**
 * The balance card of Home in its states (BalanceCard.md, #413). Its phrases come from the sums, not from
 * labels, so «+30%» narrows the card instead: a phrase 30% longer in the line's 318px of a 390px screen
 * wraps where the same phrase does in 318 / 1.3 ≈ 245px. The card is 358px wide, as on a 390px screen.
 */
export function BalanceCardSamples({ long }: { long: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const month = Number(TODAY.slice(5, 7));
  return (
    <Suspense fallback={null}>
      <div className="flex flex-col gap-3">
        {SAMPLES.map((sample) => (
          <BalanceCardView
            key={sample.key}
            accounts={{ data: ACCOUNTS, isError: false }}
            totals={{ data: sample.totals, isError: false }}
            defaultAccountId="card"
            month={month}
            expanded={expanded}
            onToggle={() => setExpanded((value) => !value)}
            onRetry={() => {}}
            className={long ? 'w-[285px] max-w-full' : 'w-[358px] max-w-full'}
          />
        ))}
      </div>
    </Suspense>
  );
}
