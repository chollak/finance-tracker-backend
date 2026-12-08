// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { apiClient } from '@/shared/api';
import { useUserStore } from '@/entities/user/model/store';
import { AskSheet } from './AskSheet';

/** #788: «Спросить Kapelka» in a bottom sheet — a question to start from or a typed one, the answer or why there is none. */

vi.mock('@/shared/api/client', () => {
  const pending = () => new Promise<never>(() => {});
  return {
    REQUEST_TIMEOUT_CODE: 'REQUEST_TIMEOUT',
    apiClient: { get: vi.fn(pending), post: vi.fn(pending), put: vi.fn(pending), patch: vi.fn(pending), delete: vi.fn(pending) },
  };
});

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
  vi.restoreAllMocks();
});

async function settle() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function renderSheet() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <AskSheet open onOpenChange={() => {}} />
      </QueryClientProvider>
    )
  );
}

const sheetText = () => document.body.textContent ?? '';
const button = (name: string) =>
  [...document.body.querySelectorAll('button')].find((item) => item.textContent === name || item.getAttribute('aria-label') === name);

describe('«Спросить Kapelka» (#788)', () => {
  it('asks a question to start from and shows the answer under it', async () => {
    vi.mocked(apiClient.post).mockReset().mockResolvedValue({ success: true, data: { answer: 'Больше всего — на еду.', asOf: '2026-12-07' } } as never);
    await renderSheet();

    await act(async () => button('Куда ушло больше всего в этом месяце?')?.click());
    await settle();

    expect(vi.mocked(apiClient.post)).toHaveBeenCalledWith('/ask', { question: 'Куда ушло больше всего в этом месяце?' }, expect.anything());
    expect(sheetText()).toContain('Больше всего — на еду.');
    expect(button('Сколько я трачу на еду в месяц?')).toBeUndefined();
  });

  it('says the questions of the day are spent on 429 AI_DAILY_LIMIT', async () => {
    vi.mocked(apiClient.post).mockReset().mockRejectedValue({ statusCode: 429, code: 'AI_DAILY_LIMIT', message: 'spent' });
    await renderSheet();

    await act(async () => button('Где я трачу больше обычного?')?.click());
    await settle();

    expect(sheetText()).toContain('Вопросы на сегодня закончились — завтра снова.');
  });

  it('keeps «Спросить» off while the field is empty and shows «Считаю…» while the answer comes', async () => {
    vi.mocked(apiClient.post).mockReset().mockImplementation(() => new Promise<never>(() => {}));
    await renderSheet();
    expect(button('Спросить')?.disabled).toBe(true);

    const input = document.body.querySelector('input') as HTMLInputElement;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setValue?.call(input, 'Сколько на такси?');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(button('Спросить')?.disabled).toBe(false);

    await act(async () => input.form?.requestSubmit());

    expect(input.value).toBe('');
    expect(sheetText()).toContain('Сколько на такси?');
    expect(sheetText()).toContain('Считаю…');
    expect(button('Kapelka отвечает')?.disabled).toBe(true);
  });

  it('confirms a command over past records, then undoes it (#896)', async () => {
    useUserStore.setState({ userId: 'u1' });
    const action = { kind: 'delete', ids: ['r1'] };
    vi.mocked(apiClient.post)
      .mockReset()
      .mockResolvedValueOnce({ success: true, data: { answer: 'Удалить «такси · 18 000 сум · вчера»?', asOf: '2026-12-08', confirm: { label: 'Удалить', action } } } as never)
      .mockResolvedValueOnce({ success: true, data: { answer: 'Удалил «такси · 18 000 сум · вчера».', done: { undo: { kind: 'restore', ids: ['r1'] } } } } as never)
      .mockResolvedValueOnce({ success: true, data: { answer: 'Вернул как было.', done: { undo: action } } } as never);
    await renderSheet();

    await act(async () => button('Какой месяц был самым дорогим?')?.click());
    await settle();
    expect(sheetText()).toContain('Удалить «такси · 18 000 сум · вчера»?');

    await act(async () => button('Удалить')?.click());
    await settle();
    expect(vi.mocked(apiClient.post)).toHaveBeenNthCalledWith(2, '/ask/apply', { action });
    expect(sheetText()).toContain('Удалил «такси · 18 000 сум · вчера».');
    expect(button('Удалить')).toBeUndefined();

    await act(async () => button('Отменить')?.click());
    await settle();
    expect(vi.mocked(apiClient.post)).toHaveBeenNthCalledWith(3, '/ask/apply', { action: { kind: 'restore', ids: ['r1'] } });
    expect(sheetText()).toContain('Вернул как было.');
    expect(button('Отменить')).toBeUndefined();
  });
});
