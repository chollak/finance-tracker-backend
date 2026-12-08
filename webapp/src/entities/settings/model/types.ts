import type { ApiSchema } from '@/shared/api';

/**
 * The user's settings as `GET /api/settings` returns them (FT-098, docs/api/openapi.yaml `UserSettings`). `onboardedAt`
 * null shows «Сколько у вас сейчас денег?» (FT-109); `displayCurrency` is «Сум / USD» on Home (FT-137).
 */
export type UserSettings = ApiSchema<'UserSettings'>;

/** What `PATCH /api/settings` changes; the user and the own rate are not set here. */
export type SettingsPatch = Partial<Omit<UserSettings, 'userId' | 'fxOwnRateMinor' | 'fxOwnSince'>>;
