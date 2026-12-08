/**
 * Application-layer access to the counters (#703), registered by the composition root as the logger is: until then
 * (and in tests that register none) a counter goes nowhere.
 */
import type { MetricsRecorder } from '../../domain/ports/Metrics';

export type { MetricsRecorder };

const NOWHERE: MetricsRecorder = { count: () => undefined, seen: () => undefined };
let recorder: MetricsRecorder = NOWHERE;

export function registerMetrics(next: MetricsRecorder | null): void {
  recorder = next ?? NOWHERE;
}

export function getMetrics(): MetricsRecorder {
  return recorder;
}

/**
 * Runs a call to an outside service and counts it: `<name>.calls`, `<name>.errors` when it throws, `<name>.ms` — the
 * time it took, summed (the digest divides by the calls).
 */
export async function timed<T>(name: string, call: () => Promise<T>, now: () => number = Date.now): Promise<T> {
  const started = now();
  const metrics = getMetrics();
  metrics.count(`${name}.calls`);
  try {
    return await call();
  } catch (error) {
    metrics.count(`${name}.errors`);
    throw error;
  } finally {
    metrics.count(`${name}.ms`, Math.max(0, Math.round(now() - started)));
  }
}
