// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/shared/lib/offline', () => ({ useIsOffline: () => false }));

import { ReadFailed } from './read-failed';

/** #708: a read the server answered with an error shows its request id, the key to its lines in the log. */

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
});

function render(error: unknown, layout: 'card' | 'row' = 'card') {
  act(() => root.render(<ReadFailed text="Не удалось загрузить счета." onRetry={() => {}} error={error} layout={layout} />));
  return container.textContent ?? '';
}

describe('ReadFailed and the request id', () => {
  it.each(['card', 'row'] as const)('shows «Номер запроса» of an error the server answered (%s)', layout => {
    expect(render({ statusCode: 500, message: 'Request failed', requestId: 'a1b2c3d4e5f60718' }, layout)).toContain(
      'Номер запроса: a1b2c3d4e5f60718'
    );
  });

  it('says nothing of it without a connection: the server never saw the read', () => {
    expect(render({ statusCode: 0, message: 'Network error', requestId: 'a1b2c3d4e5f60718' })).not.toContain('Номер запроса');
  });

  it('says nothing of it without an error', () => {
    expect(render(undefined)).not.toContain('Номер запроса');
  });
});
