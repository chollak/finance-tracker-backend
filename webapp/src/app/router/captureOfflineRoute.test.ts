import { describe, expect, it } from 'vitest';
import { matchRoutes } from 'react-router-dom';
import { ROUTES } from '@/shared/lib/constants/routes';
import { parentPath } from '@/shared/lib/navigation';
import { appRoutes } from './appRoutes';

/**
 * FT-129, board «Чек без связи»: the honest screen of receipts without a connection is an app screen of its own, and
 * «Назад» from it is Home. Voice has no such screen (#314): there is no voice in the Mini App, online or not, so the old
 * address `/offline-voice` is an unknown one.
 */

const screenAt = (path: string) => matchRoutes(appRoutes, path)?.at(-1)?.route.path;

describe('the offline screen of receipts', () => {
  it('has its own address', () => {
    expect(screenAt(ROUTES.RECEIPT_OFFLINE)).toBe(ROUTES.RECEIPT_OFFLINE);
  });

  it('returns to Home', () => {
    expect(parentPath(ROUTES.RECEIPT_OFFLINE)).toBe(ROUTES.HOME);
  });
});

describe('voice without a connection (#314)', () => {
  it('has no screen: the old address is not found', () => {
    expect(screenAt('/offline-voice')).toBe('*');
  });
});
