import path from 'path';
import { Worker } from 'worker_threads';

/**
 * A time test that fails rather than hangs (#632). A quadratic regression in synchronous code holds Jest's own thread,
 * so neither its timeout nor the test's `expect(ms)` ever runs: the run just stops. Here the call runs in a worker
 * thread, and the test thread stops it past a deadline — the test goes red with the reason.
 *
 * `modulePath` is from the repository root; `exportName` is a function of it; `args` must be cloneable (strings, plain
 * objects). Resolves with the call's own time, without the worker's start and the module's loading.
 */
export function timedInWorker(modulePath: string, exportName: string, args: unknown[], deadlineMs: number): Promise<number> {
  const root = path.resolve(__dirname, '..', '..');
  const worker = new Worker(
    `
    const { parentPort, workerData } = require('worker_threads');
    require('ts-node').register({ transpileOnly: true, project: workerData.project });
    const run = require(workerData.module)[workerData.exportName];
    parentPort.postMessage({ ready: true });
    const started = performance.now();
    run(...workerData.args);
    parentPort.postMessage({ ms: performance.now() - started });
    `,
    {
      eval: true,
      workerData: {
        project: path.join(root, 'tsconfig.test.json'),
        module: path.join(root, modulePath),
        exportName,
        args,
      },
    },
  );
  return new Promise((resolve, reject) => {
    let timer: NodeJS.Timeout | undefined;
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      void worker.terminate();
      settle();
    };
    worker.on('message', (message: { ready?: true; ms?: number }) => {
      if (message.ready) {
        // The deadline counts from the call, not from loading TypeScript
        timer = setTimeout(
          () => finish(() => reject(new Error(`${exportName} did not finish in ${deadlineMs} ms: not linear any more?`))),
          deadlineMs,
        );
      } else if (message.ms !== undefined) {
        const { ms } = message;
        finish(() => resolve(ms));
      }
    });
    worker.on('error', error => finish(() => reject(error)));
  });
}
