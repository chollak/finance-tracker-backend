import { KeyedQueue } from '../src/shared/application/concurrency/keyedQueue';

/**
 * #495: `KeyedQueue` (#491) — tasks of one key one after another, of different keys side by side; a failed task frees
 * its key; a key with nothing left to run leaves no entry.
 */

interface Gate {
  promise: Promise<void>;
  open: () => void;
}

function gate(): Gate {
  let open!: () => void;
  const promise = new Promise<void>(resolve => { open = resolve; });
  return { promise, open };
}

/** Lets every queued `then` run. */
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

const tailsOf = (queue: KeyedQueue): Map<string, Promise<unknown>> => queue['tails'];

describe('KeyedQueue (#495)', () => {
  it('runs tasks of one key in the order they came, the next only after the previous ends', async () => {
    const queue = new KeyedQueue();
    const log: string[] = [];
    const first = gate();

    const a = queue.run('record', async () => { log.push('a start'); await first.promise; log.push('a end'); return 'a'; });
    const b = queue.run('record', async () => { log.push('b'); return 'b'; });
    const c = queue.run('record', async () => { log.push('c'); return 'c'; });
    await settle();

    expect(log).toEqual(['a start']);
    first.open();

    await expect(Promise.all([a, b, c])).resolves.toEqual(['a', 'b', 'c']);
    expect(log).toEqual(['a start', 'a end', 'b', 'c']);
  });

  it('keeps the key held while a later task runs: the end of an earlier one does not free it', async () => {
    const queue = new KeyedQueue();
    const second = gate();
    const log: string[] = [];

    const a = queue.run('record', async () => { log.push('a'); });
    const b = queue.run('record', async () => { log.push('b start'); await second.promise; log.push('b end'); });
    await a;
    await settle();

    // A task that comes while b runs waits for it
    const c = queue.run('record', async () => { log.push('c'); });
    await settle();
    expect(log).toEqual(['a', 'b start']);

    second.open();
    await Promise.all([b, c]);
    expect(log).toEqual(['a', 'b start', 'b end', 'c']);
  });

  it('runs tasks of different keys side by side', async () => {
    const queue = new KeyedQueue();
    const blocked = gate();
    const log: string[] = [];

    const slow = queue.run('one', async () => { await blocked.promise; log.push('one'); });
    const fast = queue.run('two', async () => { log.push('two'); });

    await fast;
    expect(log).toEqual(['two']);
    blocked.open();
    await slow;
    expect(log).toEqual(['two', 'one']);
  });

  it('frees the key after a task rejects: the next runs, the caller still gets the error', async () => {
    const queue = new KeyedQueue();

    const failed = queue.run('record', async () => { throw new Error('write failed'); });
    const next = queue.run('record', async () => 'next');

    await expect(failed).rejects.toThrow('write failed');
    await expect(next).resolves.toBe('next');
  });

  it('frees the key after a task throws before returning a promise', async () => {
    const queue = new KeyedQueue();

    const failed = queue.run('record', (() => { throw new Error('sync'); }) as () => Promise<void>);
    const next = queue.run('record', async () => 'next');

    await expect(failed).rejects.toThrow('sync');
    await expect(next).resolves.toBe('next');
  });

  it('leaves no entry once the tasks of a key end, after success and failure alike', async () => {
    const queue = new KeyedQueue();
    const runs: Promise<unknown>[] = [];
    for (let i = 0; i < 50; i++) {
      runs.push(queue.run(`record-${i % 5}`, async () => {
        if (i % 3 === 0) throw new Error('failed');
        return i;
      }));
    }

    await Promise.allSettled(runs);
    await settle();

    expect(tailsOf(queue).size).toBe(0);
  });
});
