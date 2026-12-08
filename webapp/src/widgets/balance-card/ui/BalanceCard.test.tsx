import { afterEach, describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { accountKeys, type Account, type AccountsOverview } from '@/entities/account';
import { settingsKeys, type UserSettings } from '@/entities/settings';
import { signInForStaticRender } from '@/entities/user/model/staticRenderUser';
import { NBSP } from '@/shared/lib/money';
import { BalanceCard, BalanceCardView } from './BalanceCard';

/**
 * #409: the edges of the balance card after #367. Rendered to static markup (no DOM); the widths were
 * measured at 390px on `/dev/pastel` (BalanceCard.md).
 */

const USER_ID = '900000001';

function account(overrides: Partial<Account>): Account {
  return {
    id: 'card',
    name: 'Карта',
    kind: 'card',
    currency: 'UZS',
    openingBalanceMinor: 0,
    openingDate: '2026-12-01',
    isHidden: false,
    sortOrder: 10,
    balanceMinor: 0,
    ...overrides,
  };
}

const ACCOUNTS: AccountsOverview = {
  accounts: [
    account({ id: 'cash', name: 'Наличные', kind: 'cash', balanceMinor: 125_000_000, sortOrder: 10 }),
    account({ id: 'card', name: 'Карта', balanceMinor: 318_000_000, sortOrder: 20 }),
  ],
  totalMinor: 443_000_000,
  rate: null,
  missingRate: false,
};

const SETTINGS: UserSettings = {
  userId: USER_ID,
  theme: 'telegram',
  dailySummaryEnabled: false,
  dailySummaryTime: '21:00',
  auditEnabled: false,
  auditTime: '10:00',
  goalAlertsEnabled: false,
  fxOwnRateMinor: null,
  fxOwnSince: null,
  defaultAccountId: 'card',
  onboardedAt: '2026-12-01T10:00:00.000Z',
  receiptTipsSeen: 0,
  auditInviteSnoozedUntil: null,
  displayCurrency: 'UZS',
  monthPlanMinor: null,
};

const heading = (html: string) =>
  (html.match(/<h1[^>]*>.*?<\/h1>/)?.[0] ?? '').replace(/<[^>]+>/g, ' ').replace(/[ \t\n\r]+/g, ' ').trim();

function render(client: QueryClient): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BalanceCard />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('the balance card when the settings come after the accounts (#409)', () => {
  let signOut = () => {};
  afterEach(() => signOut());

  it('names the first account in сум under the total until then, and the chosen account once they are in', () => {
    signOut = signInForStaticRender({ userId: USER_ID });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(accountKeys.list(USER_ID), ACCOUNTS);

    const line = (html: string) => html.match(/aria-label="([^"]*)" aria-expanded/)?.[1];
    expect(heading(render(client))).toBe(`Всего на 2 счетах 4${NBSP}430${NBSP}000 сум`);
    expect(line(render(client))).toBe(`Наличные: 1${NBSP}250${NBSP}000${NBSP}сум. Все счета`);

    client.setQueryData(settingsKeys.detail(USER_ID), SETTINGS);

    expect(line(render(client))).toBe(`Карта: 3${NBSP}180${NBSP}000${NBSP}сум. Все счета`);
  });
});

describe('the line of the total (#409)', () => {
  const card = renderToStaticMarkup(
    <MemoryRouter>
      <BalanceCardView
        accounts={{ data: ACCOUNTS, isError: false }}
        totals={{ data: undefined, isError: false }}
        defaultAccountId="card"
        month={12}
        expanded={false}
        onToggle={() => {}}
        onRetry={() => {}}
      />
    </MemoryRouter>
  );
  const button = card.match(/<button[^>]*aria-expanded[^>]*>.*?<\/button>/)?.[0] ?? '';
  const classes = (tag: string) => tag.match(/class="([^"]*)"/)?.[1].split(' ') ?? [];

  it('grows with a label that wraps instead of letting it out of its 44px (Uzbek is 30% longer)', () => {
    expect(classes(button)).toContain('min-h-touch');
    expect(classes(button)).not.toContain('h-touch');
  });

  it('lets the label shrink and wrap in 20px lines, two of them inside the 44px; the total never wraps', () => {
    const label = button.match(/<span[^>]*>Карта<\/span>/)?.[0] ?? '';

    expect(classes(label)).toEqual(expect.arrayContaining(['min-w-0', 'leading-5']));
    expect(button).toMatch(/<span class="[^"]*shrink-0[^"]*"><span class="[^"]*whitespace-nowrap/);
  });
});
