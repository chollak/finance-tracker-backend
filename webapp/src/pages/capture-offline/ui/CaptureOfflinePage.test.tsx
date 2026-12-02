// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { ROUTES } from '@/shared/lib/constants/routes';
import { ReceiptOfflinePage } from './CaptureOfflinePage';

/**
 * FT-129, board «Чек без связи» (ProblemScreen.md): receipts are read on the server, so without a connection the screen
 * says so honestly and offers the one exit that surely works — «Ввести вручную», whose record is kept on the device.
 * «Отмена» goes back. Voice has no such screen (#314): it is not in the Mini App at all, so nothing may say it works
 * here with a connection.
 */

let root: Root | null = null;
let container: HTMLDivElement;
let shownPath = '';
let shownState: unknown = null;

function Where() {
  const location = useLocation();
  useEffect(() => {
    shownPath = location.pathname;
    shownState = location.state;
  });
  return null;
}

async function open(): Promise<void> {
  const path = ROUTES.RECEIPT_OFFLINE;
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <MemoryRouter initialEntries={[ROUTES.HOME, path]} initialIndex={1}>
        <Routes>
          <Route path={path} element={<ReceiptOfflinePage />} />
          <Route path="*" element={null} />
        </Routes>
        <Where />
      </MemoryRouter>
    );
  });
}

async function press(name: string): Promise<void> {
  const target = [...container.querySelectorAll('button')].find((button) => button.textContent === name);
  if (!target) throw new Error(`No button «${name}»`);
  await act(async () => {
    target.click();
  });
}

const text = () => container.textContent?.replace(/\s+/g, ' ') ?? '';

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
});

describe('a receipt without a connection', () => {
  it('says receipts are read only with a connection and the record can be completed with it later', async () => {
    await open();

    expect(container.querySelector('h1')?.textContent).toBe('Чек читается только со связью');
    expect(text()).toContain(
      'Чеки распознаются на сервере. Запишите сумму вручную — запись сохранится на этом устройстве. Когда связь вернётся, чек можно снять и дополнить им запись.'
    );
    expect([...container.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Отмена', 'Ввести вручную']);
  });

  it('«Ввести вручную» opens the manual entry in its place, which returns to Home after the save', async () => {
    await open();

    await press('Ввести вручную');

    expect(shownPath).toBe(ROUTES.MANUAL_ENTRY);
    expect(shownState).toEqual({ from: ROUTES.HOME });
  });

  it('«Отмена» goes back', async () => {
    await open();

    await press('Отмена');

    expect(shownPath).toBe(ROUTES.HOME);
  });

  it('says nothing about voice', async () => {
    await open();

    expect(text()).not.toMatch(/[Гг]олос|[Рр]ечь/);
  });
});
