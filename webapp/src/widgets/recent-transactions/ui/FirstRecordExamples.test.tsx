// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIRST_RECORD_EXAMPLES } from '../lib/firstRecordExamples';
import { FirstRecordExamples } from './FirstRecordExamples';

/** #816: the empty Home shows phrases to try; a tap puts one into the composer, nothing is written yet. */
describe('the examples of the empty Home (#816)', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('lists three phrases, each a button with a 60px row that names what it becomes', () => {
    act(() => root.render(<FirstRecordExamples onPick={() => {}} />));
    const buttons = [...host.querySelectorAll('button')];

    expect(buttons).toHaveLength(FIRST_RECORD_EXAMPLES.length);
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Вписать «Кофе 25к» в поле',
      'Вписать «Зарплата 12 млн» в поле',
      'Вписать «Вчера такси 30к» в поле',
    ]);
    expect(buttons[0].className).toContain('min-h-row');
    expect(host.textContent).toContain('Станет: Кафе');
  });

  it('gives the tapped phrase to the composer', () => {
    const onPick = vi.fn();
    act(() => root.render(<FirstRecordExamples onPick={onPick} />));

    act(() => host.querySelectorAll('button')[1].click());

    expect(onPick).toHaveBeenCalledWith('Зарплата 12 млн');
  });
});
