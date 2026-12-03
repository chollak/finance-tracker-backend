// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { showUndoToast, useUndoToastStore } from '@/shared/lib/undo';
import { UndoToast } from './undo-toast';

/**
 * Toast.md (#567): the second line wraps onto a second one before it is cut, so a long reason «не записал» or a label
 * 30% longer (Uzbek) is read whole; past two lines it ends with an ellipsis. jsdom draws no layout: the classes say it.
 */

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
  useUndoToastStore.getState().clear();
});

function renderWith(detail: string) {
  act(() => {
    showUndoToast({ kind: 'info', title: 'Не записал: машина', detail });
  });
  act(() => root.render(<UndoToast />));
  return [...container.querySelectorAll('span')].find((span) => span.textContent === detail);
}

describe('UndoToast', () => {
  it('lets the second line take two lines before the ellipsis', () => {
    const detail = renderWith('Сумма должна быть числом больше нуля');
    expect(detail?.className).toContain('line-clamp-2');
    expect(detail?.className).not.toContain('truncate');
  });

  it('breaks a word too long for the line instead of pushing «Отменить» away', () => {
    const detail = renderWith('Супермаркетгипермаркетмакромаркет · −145 000 сум');
    expect(detail?.className).toContain('[overflow-wrap:anywhere]');
  });

  it('keeps the title to two lines too, a word too long for the line broken (#571)', () => {
    renderWith('Сумма больше 1 000 000 000');
    const title = [...container.querySelectorAll('span')].find((span) => span.textContent === 'Не записал: машина');
    expect(title?.className).toContain('line-clamp-2');
    expect(title?.className).toContain('[overflow-wrap:anywhere]');
  });
});
