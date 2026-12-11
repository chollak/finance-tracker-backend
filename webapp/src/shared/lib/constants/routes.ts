/**
 * The query parameter that names a record whose sheet a screen opens: Home for the bot's «Изменить» (FT-115),
 * History for a record of the account screen (FT-118).
 */
export const RECORD_PARAM = 'record';

/** The query parameter History starts narrowed by: an account (FT-118, records of the account screen). */
export const ACCOUNT_PARAM = 'account';

/** The query parameter History opens as «Проверить» with (#765): only the records under a question. */
export const REVIEW_PARAM = 'review';

/** The query parameter of the transfer form: the account it starts from (FT-119). */
export const TRANSFER_FROM_PARAM = 'from';

/** The query parameter manual entry starts as an income with (`?type=income`): an empty month of income leads there. */
export const ENTRY_TYPE_PARAM = 'type';

/** Analytics (FT-121): the month shown (YYYY-MM; the current one when absent) and expenses or income. */
export const ANALYTICS_MONTH_PARAM = 'month';
export const ANALYTICS_TYPE_PARAM = 'type';

function analyticsSearch(view: { month?: string; type?: 'expense' | 'income' }): string {
  const query = new URLSearchParams();
  if (view.month) query.set(ANALYTICS_MONTH_PARAM, view.month);
  if (view.type === 'income') query.set(ANALYTICS_TYPE_PARAM, 'income');
  const search = query.toString();
  return search ? `?${search}` : '';
}

// Route constants for type-safe navigation
export const ROUTES = {
  HOME: '/',

  // Transactions
  TRANSACTIONS: '/transactions',
  // History narrowed to an account with a record's sheet open: a record of the account screen opens there (FT-118,
  // design-system «Экран счёта»)
  ACCOUNT_RECORD: (accountId: string, recordId: string) =>
    `/transactions?${new URLSearchParams({ [ACCOUNT_PARAM]: accountId, [RECORD_PARAM]: recordId })}`,
  // «Проверить» (#765): History of only the records the parse was unsure of, opened from Home's row
  REVIEW_RECORDS: `/transactions?${REVIEW_PARAM}=1`,
  // A record: Home with its sheet open (FT-115; the edit page /transactions/:id/edit is gone)
  RECORD: (id: string) => `/?${RECORD_PARAM}=${encodeURIComponent(id)}`,

  // Manual entry (FT-113): a way to write, opened by the keypad button of Home's composer and by «Ввести вручную»
  // without a connection (FT-129); an empty month of analytics opens it on its own side (FT-121)
  MANUAL_ENTRY: '/add',
  MANUAL_ENTRY_OF: (type: 'expense' | 'income') => (type === 'income' ? `/add?${ENTRY_TYPE_PARAM}=income` : '/add'),

  // The review of the records a phrase sent from the composer made (FT-114)
  CAPTURE_REVIEW: '/review',

  // Without a connection the camera of the composer opens this honest screen (FT-129): receipts are read on the server;
  // «Ввести вручную» writes on the device. Voice has no such screen (#314): it is not in the Mini App
  RECEIPT_OFFLINE: '/offline-receipt',

  // Analytics (FT-121): the month's expenses or income by category, opened from Home's tiles; a category opens its
  // own screen with the days and the operations
  ANALYTICS: '/analytics',
  ANALYTICS_VIEW: (view: { month?: string; type?: 'expense' | 'income' }) => `/analytics${analyticsSearch(view)}`,
  // The list it was opened from goes with it (#934): refunds make «Возврат», a category of income, a row of expenses
  ANALYTICS_CATEGORY: (id: string, month?: string, type?: 'expense' | 'income') =>
    `/analytics/categories/${encodeURIComponent(id)}${analyticsSearch({ month, type })}`,

  // The spending audit of the month before (FT-132): opened from Home's invitation and «Цели после ревизии», from «Ещё»
  // and under the month it audits in analytics
  AUDIT: '/audit',

  // More
  MORE: '/more',
  // The categories (FT-127): opened from «Ещё», whose «Назад» it returns to
  CATEGORIES: '/more/categories',

  // Accounts and the USD rate (FT-118): opened from the balance card on Home; an account opens its own screen
  ACCOUNTS: '/accounts',
  ACCOUNT: (id: string) => `/accounts/${encodeURIComponent(id)}`,
  // The transfer and exchange form (FT-119), from the accounts or from an account (`from`)
  TRANSFER: (fromId?: string) => `/accounts/transfer${fromId ? `?${new URLSearchParams({ [TRANSFER_FROM_PARAM]: fromId })}` : ''}`,
} as const;

// API endpoints
export const API_ENDPOINTS = {
  // Signing in to the web app through the bot (FT-128): the login this browser waits for and its session. The secrets
  // are httpOnly cookies the page never sees
  AUTH: {
    WEB_LOGIN: '/auth/web-login',
    SESSION: '/auth/session',
  },

  // The user's categories (FT-099); the user comes from authentication. The categories screen (FT-127) adds one,
  // renames, recolours, hides and shows; «Отменить» after «Категория добавлена» deletes it while nothing went in it
  CATEGORIES: {
    LIST: '/categories',
    CREATE: '/categories',
    UPDATE: (id: string) => `/categories/${encodeURIComponent(id)}`,
    DELETE: (id: string) => `/categories/${encodeURIComponent(id)}`,
  },

  // The user's settings (FT-098): theme, notifications, whether the first launch is done
  SETTINGS: '/settings',

  // «Удалить мои данные» in «Ещё» (#773): everything of the signed-in person
  MY_DATA: '/me/data',

  // «Спросить Kapelka» on Home (#788): a question about one's own money, answered by the AI
  ASK: '/ask',
  // Confirm, choose or undo an action of the assistant (#896)
  ASK_APPLY: '/ask/apply',

  // «Скоро» on Home (#789): the regular payments of the next days
  REGULAR_SOON: '/regular-payments/soon',

  // Accounts (FT-101); the first launch sets their opening balances (FT-109)
  ACCOUNTS: {
    LIST: '/accounts',
    CREATE: '/accounts',
    UPDATE: (id: string) => `/accounts/${encodeURIComponent(id)}`,
    // «Отменить» after «Счёт добавлен»: only an account no operation has touched (FT-118)
    DELETE: (id: string) => `/accounts/${encodeURIComponent(id)}`,
    // The account screen: the account with its balance and its records and moves by day (FT-104, FT-118), read in
    // windows back in time
    OPERATIONS: (id: string, range: { from?: string; to?: string } = {}) => {
      const query = new URLSearchParams();
      if (range.from) query.set('from', range.from);
      if (range.to) query.set('to', range.to);
      const search = query.toString();
      return `/accounts/${encodeURIComponent(id)}/operations${search ? `?${search}` : ''}`;
    },
    OPENING_BALANCES: '/accounts/opening-balances',
  },

  // All records and moves as CSV (FT-126): a download in a browser, a file in the chat with the bot in Telegram
  EXPORT: {
    FILE: '/export',
    CHAT: '/export/chat',
  },

  // Transfers, exchanges and balance adjustments (FT-104); deleted softly and restored
  MOVES: {
    CREATE: '/moves',
    DELETE: (id: string) => `/moves/${encodeURIComponent(id)}`,
    RESTORE: (id: string) => `/moves/${encodeURIComponent(id)}/restore`,
  },

  // USD rate in effect for the user: own or the Central Bank's (FT-102)
  RATES: {
    USD: '/rates/usd',
    // The user's own rate: PUT sets it (with `since` to bring a previous one back), DELETE returns to the CBU's (FT-119)
    USD_OWN: '/rates/usd/own',
  },

  // Transactions
  TRANSACTIONS: {
    // History of the signed-in user, newest first (FT-107): search, filters and the next page's cursor (FT-116);
    // the user comes from authentication
    HISTORY: (
      params: {
        q?: string;
        categoryIds?: string[];
        accountIds?: string[];
        type?: 'income' | 'expense';
        /** Only the records to check (#765). */
        needsReview?: boolean;
        cursor?: string;
        limit?: number;
      } = {}
    ) => {
      const query = new URLSearchParams();
      if (params.q) query.set('q', params.q);
      if (params.categoryIds?.length) query.set('categoryIds', params.categoryIds.join(','));
      if (params.accountIds?.length) query.set('accountIds', params.accountIds.join(','));
      if (params.type) query.set('type', params.type);
      if (params.needsReview) query.set('needsReview', 'true');
      if (params.cursor) query.set('cursor', params.cursor);
      if (params.limit) query.set('limit', String(params.limit));
      const search = query.toString();
      return `/transactions${search ? `?${search}` : ''}`;
    },
    // Income and expenses of a period through the one totals service (FT-111)
    TOTALS: (range: { from: string; to: string }) => `/transactions/totals?from=${range.from}&to=${range.to}`,
    // Frequent expenses of the last 30 days for the quick chips (FT-114); the user from authentication
    FREQUENT: '/transactions/frequent',
    CREATE: '/transactions',
    // One record of the user, as the record sheet reads it (FT-115)
    DETAIL: (id: string) => `/transactions/${id}`,
    UPDATE: (id: string) => `/transactions/${id}`,
    DELETE: (id: string) => `/transactions/${id}`,
    // «Отменить» after a delete brings the record back (FT-105)
    RESTORE: (id: string) => `/transactions/${id}/restore`,
  },

  // Analytics (FT-120): a month by category with a fair comparison, and one category by day; the user comes from
  // authentication
  ANALYTICS: {
    MONTH: (params: { month?: string; type: 'expense' | 'income' }) =>
      `/analytics?${new URLSearchParams({ ...(params.month ? { month: params.month } : {}), type: params.type })}`,
    CATEGORY: (id: string, month?: string, type?: 'expense' | 'income') => {
      const query = new URLSearchParams({ ...(month ? { month } : {}), ...(type ? { type } : {}) }).toString();
      return `/analytics/categories/${encodeURIComponent(id)}${query ? `?${query}` : ''}`;
    },
  },

  // The spending audit and its goals (FT-131); the user comes from authentication
  AUDITS: {
    CURRENT: '/audits/current',
    CANDIDATE: (auditId: string, candidateId: string) => `/audits/${encodeURIComponent(auditId)}/candidates/${encodeURIComponent(candidateId)}`,
    FINISH: (auditId: string) => `/audits/${encodeURIComponent(auditId)}/finish`,
  },
  GOALS: {
    LIST: '/goals',
    UPDATE: (goalId: string) => `/goals/${encodeURIComponent(goalId)}`,
  },

  // Quick Capture — one line of natural text → saved records (docs/QUICK_CAPTURE_API.md)
  QUICK_CAPTURE: '/quick-capture',
} as const;
