// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { useConnectivityStore } from '@/shared/lib/offline';
import { reloadHere } from '@/shared/lib/navigation/reload';
import { useUndoToastStore } from '@/shared/lib/undo';
import { openRecordSheet, useRecordSheetStore } from '../model/recordSheetStore';
import { RecordSheet } from './RecordSheet';

/**
 * #378: the sheet's own piece did not load. A browser may keep a failed module until the app is loaded again (and a
 * piece the sheet's piece imports fails the same way under any URL), so the sheet offers «Обновить», as a screen whose
 * code did not load does (#240); «Проверьте связь» only when there is no connection. The failure is not kept: the next
 * record opened tries the piece again, with the sheet's skeleton until it is in. The lazy component lives as long as
 * the module, so the tests run in order.
 */

type Session = (props: { target: { id: string }; quiet?: boolean }) => ReactElement;

const piece = vi.hoisted(() => ({
  fails: true,
  loads: 0,
  module: null as { RecordSheetSession: Session } | null,
  gate: null as Promise<void> | null,
  quiet: [] as boolean[],
}));

vi.mock('./loadRecordSheet', () => ({
  loadRecordSheet: async () => {
    piece.loads += 1;
    if (piece.gate) await piece.gate;
    if (piece.fails) throw new TypeError('Failed to fetch dynamically imported module');
    piece.module = {
      RecordSheetSession: ({ target, quiet }) => {
        piece.quiet.push(quiet === true);
        return <p>Операция {target.id}</p>;
      },
    };
    return piece.module;
  },
  loadedRecordSheet: () => piece.module,
}));

vi.mock('@/shared/lib/navigation/reload', () => ({ reloadHere: vi.fn(), reloadHome: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  useRecordSheetStore.setState({ target: null, flashId: null });
  useUndoToastStore.setState({ stack: [], openSheets: 0 });
  useConnectivityStore.setState({ browserOnline: true, lost: false });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <MemoryRouter>
        <p>Главная</p>
        <RecordSheet />
      </MemoryRouter>
    )
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

async function open(id: string) {
  await act(async () => {
    openRecordSheet(id);
  });
  await settle();
}

const dialog = () => document.querySelector('[role="dialog"]');
const button = (label: string) =>
  [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label);

it('offers «Обновить» when the piece did not load, without blaming the connection', async () => {
  piece.fails = true;
  await open('t1');

  expect(dialog()?.textContent).toContain('Операция не открылась');
  expect(dialog()?.textContent).not.toContain('связ');
  await act(async () => button('Обновить')?.click());
  expect(reloadHere).toHaveBeenCalledTimes(1);

  await act(async () => button('Закрыть')?.click());
  expect(useRecordSheetStore.getState().target).toBeNull();
  expect(dialog()).toBeNull();
});

it('names the connection when there is none', async () => {
  piece.fails = true;
  useConnectivityStore.setState({ browserOnline: false });
  await open('t2');

  expect(dialog()?.textContent).toContain('Нет связи');
  expect(button('Обновить')).toBeDefined();
  await act(async () => button('Закрыть')?.click());
});

it('loads the piece again for the next record, its skeleton meanwhile, which Escape closes', async () => {
  piece.fails = false;
  const loadsBefore = piece.loads;
  let arrive = () => {};
  piece.gate = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await open('t3');

  expect(piece.loads).toBe(loadsBefore + 1);
  expect(dialog()?.querySelector('[aria-busy="true"]')?.textContent).toBe('Загружаем операцию…');
  expect(button('Закрыть')).toBeDefined();
  // The skeleton moves the toasts out of its way, and gives the place back when it closes
  expect(useUndoToastStore.getState().openSheets).toBe(1);

  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(useRecordSheetStore.getState().target).toBeNull();
  expect(dialog()).toBeNull();
  expect(useUndoToastStore.getState().openSheets).toBe(0);

  await open('t4');
  await act(async () => {
    arrive();
  });
  await settle();

  expect(dialog()).toBeNull();
  expect(useRecordSheetStore.getState().target?.id).toBe('t4');
  expect(container.textContent).toBe('ГлавнаяОперация t4');
  // It takes the skeleton's place without sliding in a second time
  expect(piece.quiet.every(Boolean)).toBe(true);
  piece.gate = null;
});
