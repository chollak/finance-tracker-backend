import { useEffect } from 'react';
import { Outlet, ScrollRestoration, useNavigate } from 'react-router-dom';
import { ROUTES } from '@/shared/lib/constants/routes';
import { useTelegramBackButton } from '@/shared/lib/navigation';
import { showSettingsButton } from '@/shared/lib/telegram';

/**
 * The frame around every app screen (FT-110). There is no bottom bar and no top navigation: Home is the
 * top of the app, History and Analytics open from it, the other sections from «Ещё». Nested screens get
 * Telegram's BackButton (kept in step here) or, outside Telegram, their own «Назад».
 * The shell owns the `<main>` landmark, so pages render `PageShell` as a plain `div`. With no bottom bar
 * it keeps the system zone (`viewport-fit=cover`: the home indicator outside Telegram) clear below every
 * screen; `space-6` above it comes from `PageShell`.
 */
export function AppShell() {
  useTelegramBackButton();
  const navigate = useNavigate();
  // «Настройки» in Telegram's menu of the Mini App opens «Ещё» (#836)
  useEffect(() => showSettingsButton(() => navigate(ROUTES.MORE)), [navigate]);

  return (
    <main className="min-h-dvh bg-bg pb-[env(safe-area-inset-bottom)]">
      <ScrollRestoration />
      <Outlet />
    </main>
  );
}
