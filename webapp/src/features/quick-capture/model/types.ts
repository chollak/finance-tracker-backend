import type { ApiSchema } from '@/shared/api';

/**
 * The POST /api/quick-capture answer, from docs/api/openapi.yaml (#785; prose — docs/QUICK_CAPTURE_API.md). The
 * server's tests check its answers against the schema, so these types are what it sends.
 */

export type CapturedTransaction = ApiSchema<'CapturedTransaction'>;

/** Without `debts`: always empty, kept by the server only for bundles from before #266. */
export type QuickCaptureResult = Omit<ApiSchema<'QuickCaptureResult'>, 'debts'>;

/** «перевёл 200к с карты на наличные» (#763): money moved between two of the user's accounts, by name. */
export type CapturedTransfer = ApiSchema<'CapturedTransfer'>;

/** «машина» in «кофе 25к, машина 1.2 млрд» (#299): not written, with why. */
export type CapturedNotWritten = ApiSchema<'CapturedNotWritten'>;

