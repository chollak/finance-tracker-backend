// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChangingValue } from './ChangingValue';
import { useArrivals } from './useArrivals';

/** #835: a changed amount and a record just written move; what the screen opened with appears at once. */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const render = (node: React.ReactNode) => act(() => root.render(node));

describe('ChangingValue', () => {
  it('shows the first value without animation, a changed one with it', () => {
    render(<ChangingValue value="19 621 000" className="tabular-nums" />);
    const first = host.querySelector('span')!;
    expect(first.textContent).toBe('19 621 000');
    expect(first.className).not.toContain('animate-value-in');
    expect(first.className).toContain('tabular-nums');

    render(<ChangingValue value="19 596 000" className="tabular-nums" />);
    const changed = host.querySelector('span')!;
    expect(changed.textContent).toBe('19 596 000');
    expect(changed.className).toContain('animate-value-in');
  });

  it('the same value again does not animate', () => {
    render(<ChangingValue value="100" />);
    render(<ChangingValue value="100" />);
    expect(host.querySelector('span')!.className).not.toContain('animate-value-in');
  });
});

function List({ ids }: { ids: string[] }) {
  const arrived = useArrivals(ids);
  return (
    <ul>
      {ids.map((id) => (
        <li key={id} data-new={arrived(id) ? 'yes' : 'no'}>
          {id}
        </li>
      ))}
    </ul>
  );
}

describe('useArrivals', () => {
  it('the list as it opened is not new; an id added later is, once', () => {
    render(<List ids={['a', 'b']} />);
    expect([...host.querySelectorAll('li')].map((li) => li.dataset.new)).toEqual(['no', 'no']);

    render(<List ids={['c', 'a', 'b']} />);
    expect([...host.querySelectorAll('li')].map((li) => li.dataset.new)).toEqual(['yes', 'no', 'no']);

    render(<List ids={['c', 'a', 'b']} />);
    expect(host.querySelector('li')!.dataset.new).toBe('no');
  });
});
