import { describe, expect, it, vi } from 'vitest';
import { openSheetForBack, topSheetClose } from './sheetBack';

/** The open sheets for Telegram's BackButton: a press closes the top one. */
describe('sheets and the BackButton', () => {
  it('without a sheet there is nothing to close', () => {
    expect(topSheetClose()).toBeNull();
  });

  it('closes the sheet on top; when it goes, the one under it is next', () => {
    const under = vi.fn();
    const top = vi.fn();
    const offUnder = openSheetForBack(under);
    const offTop = openSheetForBack(top);

    topSheetClose()?.();
    expect(top).toHaveBeenCalledTimes(1);
    expect(under).not.toHaveBeenCalled();

    offTop();
    topSheetClose()?.();
    expect(under).toHaveBeenCalledTimes(1);

    offUnder();
    expect(topSheetClose()).toBeNull();
  });

  it('keeps the same close function while the stack changes, so the BackButton is not rewired on every render', () => {
    const offFirst = openSheetForBack(vi.fn());
    const first = topSheetClose();
    const offSecond = openSheetForBack(vi.fn());

    expect(topSheetClose()).toBe(first);
    offSecond();
    offFirst();
  });
});
