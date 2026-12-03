// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { useUndoToastStore } from '@/shared/lib/undo';
import { openRecordSheet, useRecordSheetStore } from '../model/recordSheetStore';
import { RecordSheet } from './RecordSheet';

/** #378: the sheet's own piece did not load — the sheet closes and says so; the screen under it stays. */

vi.mock('./RecordSheetSession', () => {
  throw new TypeError('Failed to fetch dynamically imported module: /assets/RecordSheetSession-x.js');
});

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

it('closes the sheet and says «Не получилось открыть операцию»', async () => {
  act(() =>
    root.render(
      <MemoryRouter>
        <p>Главная</p>
        <RecordSheet />
      </MemoryRouter>
    )
  );

  await act(async () => {
    openRecordSheet('t4');
  });
  await act(async () => {
    await vi.dynamicImportSettled();
  });

  expect(useRecordSheetStore.getState().target).toBeNull();
  expect(useUndoToastStore.getState().stack.map((entry) => entry.title)).toEqual(['Не получилось открыть операцию']);
  expect(container.textContent).toBe('Главная');
});
