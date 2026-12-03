// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { openRecordSheet, useRecordSheetStore } from '../model/recordSheetStore';
import { loadRecordSheet } from './loadRecordSheet';
import { RecordSheet } from './RecordSheet';

/**
 * #378, the third review of #607: the load ahead after Home brings the sheet's piece in before any record is opened.
 * The first record opened then shows at once — no skeleton on any frame, and the sheet slides in once (not `quiet`).
 * A `lazy` component would suspend even on a module that is in, and React keeps its fallback for 300 ms.
 */

const piece = vi.hoisted(() => ({ loads: 0, quiet: [] as boolean[] }));

vi.mock('./RecordSheetSession', () => {
  piece.loads += 1;
  return {
    RecordSheetSession: ({ target, quiet }: { target: { id: string }; quiet?: boolean }) => {
      piece.quiet.push(quiet === true);
      return <p>Операция {target.id}</p>;
    },
  };
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  useRecordSheetStore.setState({ target: null, flashId: null });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('opens the first record at once when the piece came in ahead', async () => {
  // The load ahead after Home
  await loadRecordSheet();
  expect(piece.loads).toBe(1);

  act(() =>
    root.render(
      <MemoryRouter>
        <p>Главная</p>
        <RecordSheet />
      </MemoryRouter>
    )
  );

  let skeleton = false;
  const watch = new MutationObserver(() => {
    if (document.querySelector('[aria-busy="true"]')) skeleton = true;
  });
  watch.observe(document.body, { childList: true, subtree: true, attributes: true });

  act(() => {
    openRecordSheet('t1');
  });
  // In the same commit as the opening
  expect(container.textContent).toBe('ГлавнаяОперация t1');
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  watch.disconnect();

  expect(skeleton).toBe(false);
  expect(piece.quiet.length).toBeGreaterThan(0);
  expect(piece.quiet).not.toContain(true);
});
