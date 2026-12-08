// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { STARTER_CATEGORIES } from '@/entities/category/model/fixtures';
import { SoonPaymentsView } from './SoonPayments';

/** #789: «Скоро» on Home — the regular payments of the next days, as on Home of the iOS app; none — no card. */

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('«Скоро» (#789)', () => {
  it('lists each payment with when and the usual amount, only to look at', async () => {
    const category = STARTER_CATEGORIES[0];
    await act(async () =>
      root.render(
        <SoonPaymentsView
          categories={STARTER_CATEGORIES}
          payments={[
            { id: 'a', name: 'Uztelecom', categoryId: category.id, currency: 'UZS', amountMinor: 12_000_000, months: 3, lastDay: '2026-11-07', nextDay: '2026-12-07', daysAhead: 0 },
            { id: 'b', name: 'iCloud', currency: 'USD', amountMinor: 299, months: 4, lastDay: '2026-11-10', nextDay: '2026-12-10', daysAhead: 3 },
          ]}
        />
      )
    );
    const rows = [...container.querySelectorAll('li')].map((row) => row.textContent?.replace(/\u00a0/g, ' '));
    expect(container.querySelector('h2')?.textContent).toBe('Скоро');
    expect(rows).toEqual(['UUztelecomСегодня≈ 120 000 сум', 'IiCloudЧерез 3 дня≈ 2,99 USD']);
    expect(container.querySelector('button, a')).toBeNull();
  });

  it('shows nothing while none is near or before the answer', async () => {
    await act(async () => root.render(<SoonPaymentsView payments={[]} />));
    expect(container.innerHTML).toBe('');
    await act(async () => root.render(<SoonPaymentsView payments={undefined} />));
    expect(container.innerHTML).toBe('');
  });
});
