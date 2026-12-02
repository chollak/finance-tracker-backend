/**
 * Tasks of one key run one after another, tasks of different keys side by side. Inside one process only: the app
 * writes SQLite over one connection in one process, so this is enough to keep two edits of one record from reading
 * the same old state (#491).
 */
export class KeyedQueue {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(task, task);
    const tail = result.catch(() => undefined);
    this.tails.set(key, tail);
    // The last task of a key leaves no entry behind
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return result;
  }
}
