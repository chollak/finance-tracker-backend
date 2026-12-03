// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { useUndoToastStore } from '@/shared/lib/undo';
import { openRecordSheet, useRecordSheetStore } from '../model/recordSheetStore';
import { RecordSheet } from './RecordSheet';

/**
 * #378: the sheet's own piece did not load — the sheet closes and says so; the screen under it stays. The failure is
 * not kept: the next record opened tries the piece again, and shows the sheet's skeleton until it is in (the review of
 * #607). One test, in order: the lazy component lives as long as the module.
 */

const piece = vi.hoisted(() => ({ fails: true, loads: 0, gate: null as Promise<void> | null }));

vi.mock('./loadRecordSheet', () => ({
  loadRecordSheet: async () => {
    piece.loads += 1;
    if (piece.gate) await piece.gate;
    if (piece.fails) throw new TypeError('Failed to fetch dynamically imported module: /assets/RecordSheetSession-x.js');
    return { RecordSheetSession: ({ target }: { target: { id: string } }) => <p>Операция {target.id}</p> };
  },
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  useRecordSheetStore.setState({ target: null, flashId: null });
  useUndoToastStore.setState({ stack: [], openSheets: 0 });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function open(id: string) {
  await act(async () => {
    openRecordSheet(id);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it('closes the sheet and says «Не получилось открыть операцию», then opens the next record once the piece loads, its skeleton meanwhile', async () => {
  act(() =>
    root.render(
      <MemoryRouter>
        <p>Главная</p>
        <RecordSheet />
      </MemoryRouter>
    )
  );

  await open('t4');

  expect(useRecordSheetStore.getState().target).toBeNull();
  expect(useUndoToastStore.getState().stack.map((entry) => entry.title)).toEqual(['Не получилось открыть операцию']);
  expect(container.textContent).toBe('Главная');

  let arrive = () => {};
  piece.fails = false;
  piece.gate = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await open('t5');

  expect(piece.loads).toBe(2);
  expect(document.querySelector('[role="dialog"] [aria-busy="true"]')?.textContent).toBe('Загружаем операцию…');

  await act(async () => {
    arrive();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(useRecordSheetStore.getState().target?.id).toBe('t5');
  expect(container.textContent).toBe('ГлавнаяОперация t5');
});
