// @vitest-environment jsdom
import { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { openRecordSheet, useRecordSheetStore } from '../model/recordSheetStore';
import { RecordSheet } from './RecordSheet';

/**
 * #618, after #607: how an opened record is drawn — the session itself or the lazy one — is chosen once, when it
 * opens. A render after the piece came in must not swap one for the other: the session would mount again and lose what
 * was typed. And a record opened over another, without closing, is a session of its own.
 */

const piece = vi.hoisted(() => ({ mounts: 0 }));

vi.mock('./RecordSheetSession', () => ({
  RecordSheetSession: ({ target }: { target: { id: string } }) => {
    // What the session holds of its own: the record it was opened with, as a typed amount would be
    const [openedWith] = useState(target.id);
    useEffect(() => {
      piece.mounts += 1;
    }, []);
    return (
      <p>
        Операция {target.id}, открыта как {openedWith}
      </p>
    );
  },
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  useRecordSheetStore.setState({ target: null, flashId: null });
  piece.mounts = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() =>
    root.render(
      <MemoryRouter>
        <RecordSheet />
      </MemoryRouter>
    )
  );
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function settle() {
  await act(async () => {
    await vi.dynamicImportSettled();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it('opened before the piece is in: a render after it came in keeps the same session', async () => {
  await act(async () => {
    openRecordSheet('t1');
  });
  await settle();
  expect(container.textContent).toBe('Операция t1, открыта как t1');
  expect(piece.mounts).toBe(1);

  // Any later render of the opened record: the piece is in now
  const target = useRecordSheetStore.getState().target;
  await act(async () => {
    useRecordSheetStore.setState({ target: target && { ...target } });
  });
  await settle();

  expect(container.textContent).toBe('Операция t1, открыта как t1');
  expect(piece.mounts).toBe(1);
});

it('a record opened over another without closing is a session of its own', async () => {
  await act(async () => {
    openRecordSheet('t1');
  });
  await settle();
  expect(container.textContent).toBe('Операция t1, открыта как t1');

  await act(async () => {
    openRecordSheet('t2');
  });
  await settle();

  expect(container.textContent).toBe('Операция t2, открыта как t2');
  expect(piece.mounts).toBe(2);
});
