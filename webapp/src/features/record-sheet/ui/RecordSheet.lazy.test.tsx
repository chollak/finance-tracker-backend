// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { openRecordSheet, useRecordSheetStore } from '../model/recordSheetStore';
import { RecordSheet } from './RecordSheet';

/**
 * #378: every screen that lists records mounts the record sheet, Home too, and the sheet's code — the dialogs, the
 * pickers, the calendar, the keypad — is a sixth of what Home loads. Home's first paint shows no sheet, so that code
 * comes in its own piece when a record is first opened (and ahead, once Home is idle).
 */

const session = vi.hoisted(() => ({ loaded: false }));

vi.mock('./RecordSheetSession', () => {
  session.loaded = true;
  return { RecordSheetSession: ({ target }: { target: { id: string } }) => <p>Операция {target.id}</p> };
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

describe('the record sheet code', () => {
  it('is not loaded while no record is open', () => {
    act(() =>
      root.render(
        <MemoryRouter>
          <RecordSheet />
        </MemoryRouter>
      )
    );

    expect(session.loaded).toBe(false);
    expect(container.textContent).toBe('');
  });

  it('loads when a record is opened and shows it', async () => {
    act(() =>
      root.render(
        <MemoryRouter>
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

    expect(session.loaded).toBe(true);
    expect(container.textContent).toBe('Операция t4');
  });
});
