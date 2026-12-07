import type { ApiSchema } from '@/shared/api';

/**
 * The analytics answers of FT-120 as `GET /api/analytics` and `GET /api/analytics/categories/:id` give them
 * (docs/api/openapi.yaml, docs/pastel/api.md «Аналитика»): kinds and numbers in сум minor units, no copy — the screens
 * write the words (FT-121).
 */
export type AnalyticsType = ApiSchema<'RecordType'>;
export type AnalyticsChange = ApiSchema<'AnalyticsChange'>;
export type AnalyticsCategoryRow = ApiSchema<'AnalyticsCategoryRow'>;
export type AnalyticsInsight = ApiSchema<'AnalyticsInsight'>;
export type AnalyticsFrame = ApiSchema<'AnalyticsFrame'>;
export type MonthAnalytics = ApiSchema<'MonthAnalytics'>;
export type AnalyticsDay = ApiSchema<'AnalyticsDay'>;
export type CategoryAnalytics = ApiSchema<'CategoryAnalytics'>;
