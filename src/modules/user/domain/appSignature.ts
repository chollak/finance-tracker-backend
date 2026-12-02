import { isValidDateOnly } from '../../../shared/domain/dates/dateOnly';

/**
 * When the iOS app's signature expires (#450). The build is signed with a free Apple ID and lives 7 days; after that the
 * app does not start and Apple Pay payments are lost. The app reads the date from its `embedded.mobileprovision` and
 * sends it with the requests that carry its token; the server keeps the last one of the token's owner.
 */
export interface AppSignature {
  userId: string;
  /** ISO 8601, UTC. */
  expiresAt: string;
}

export interface AppSignatureRepository {
  find(userId: string): Promise<AppSignature | null>;
  /** One row per user: the new date replaces the old. */
  save(signature: AppSignature): Promise<void>;
  findAll(): Promise<AppSignature[]>;
}

/** How far from the server's clock a date is still a signature's. */
export const APP_SIGNATURE_LIMITS = {
  /** A paid Apple Developer account signs for a year; more than two is not a provisioning profile. */
  aheadMs: 2 * 366 * 24 * 60 * 60 * 1000,
  /** An expired build does not start, so a date long past is a wrong phone clock. */
  behindMs: 30 * 24 * 60 * 60 * 1000,
} as const;

// RFC 3339, as ISO8601DateFormatter writes it: seconds and a zone are required, a fraction is not
const EXPIRY_FORMAT =
  /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

/** The header's date — `2026-12-09T10:15:00Z` — or null when it is not one, or too far from `now`. */
export function parseAppSignatureExpiry(value: unknown, now: Date): Date | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const match = EXPIRY_FORMAT.exec(text);
  if (!match || !isValidDateOnly(match[1])) return null;
  const expiresAt = new Date(text);
  if (Number.isNaN(expiresAt.getTime())) return null;
  const ahead = expiresAt.getTime() - now.getTime();
  if (ahead > APP_SIGNATURE_LIMITS.aheadMs || -ahead > APP_SIGNATURE_LIMITS.behindMs) return null;
  return expiresAt;
}
