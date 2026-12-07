import { findCategory, useCategories, type Category } from '@/entities/category';
import { CategoryDot } from '@/shared/ui/pastel';
import { formatMinor, NBSP, type Currency } from '@/shared/lib/money/formatMoney';
import { isPastelColor, type PastelColor } from '@/shared/lib/pastel/categoryColors';
import { useSoonPayments, type SoonPayment } from '../api/soonPayments';
import { soonWhen } from '../lib/soonWhen';

function colorOf(payment: SoonPayment, categories: readonly Category[] | undefined): PastelColor {
  const color = findCategory(categories, payment.categoryId)?.color ?? payment.categoryColor;
  return isPastelColor(color) ? color : 'mist';
}

function currencyOf(payment: SoonPayment): Currency {
  return payment.currency === 'USD' ? 'USD' : 'UZS';
}

/** The card as it is drawn, from payments already read; nothing when there is none. */
export function SoonPaymentsView({ payments, categories }: { payments: SoonPayment[] | undefined; categories?: readonly Category[] }) {
  if (!payments?.length) return null;
  return (
    <section aria-label="Скоро" className="flex flex-col gap-2.5 pt-1">
      <h2 className="type-section text-ink">Скоро</h2>
      <ul className="rounded-card bg-card px-2 py-1">
        {payments.map((payment) => (
          <li key={payment.id} className="flex h-row items-center gap-3 pl-1.5 pr-2">
            <CategoryDot name={payment.name} color={colorOf(payment, categories)} />
            <span className="flex min-w-0 flex-1 flex-col gap-px">
              <span className="truncate text-[15px] font-bold leading-snug text-ink">{payment.name}</span>
              <span className="text-[13px] font-semibold leading-[1.3] text-ink-muted">{soonWhen(payment.daysAhead)}</span>
            </span>
            <span className="shrink-0 whitespace-nowrap text-[15px] font-extrabold tabular-nums text-ink">
              ≈{NBSP}
              {formatMinor(payment.amountMinor, currencyOf(payment))}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * «Скоро» on Home (#789, as iOS roadmap №2): the regular payments expected in the next seven days — the name, when and
 * the usual amount. Only a view: the server finds them in the records (iOS's rule, #719), nothing is set up. Nothing
 * while it reads, when it fails, or when none is near.
 */
export function SoonPayments() {
  const soon = useSoonPayments();
  const categories = useCategories();
  return <SoonPaymentsView payments={soon.data} categories={categories.data} />;
}
