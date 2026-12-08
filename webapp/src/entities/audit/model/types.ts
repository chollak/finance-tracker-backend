/**
 * The spending audit and its goals as the API gives them (FT-131, FT-142; docs/pastel/api.md «Ревизия трат и цели»).
 * Amounts are сум minor units; dates are YYYY-MM-DD, the day in Tashkent.
 */

import type { ApiSchema } from '@/shared/api';

export type AuditCandidateKind = ApiSchema<'AuditCandidateKind'>;
export type AuditDecision = ApiSchema<'AuditDecision'>;
export type GoalChoice = ApiSchema<'GoalChoice'>;
export type GoalKind = ApiSchema<'GoalKind'>;
export type AuditOperation = ApiSchema<'AuditOperation'>;
/** One spending of the audit: what the rules found and what was decided. */
export type AuditCandidate = ApiSchema<'AuditCandidate'>;
export type AuditSummary = ApiSchema<'AuditSummary'>;
/** «С 1 октября — 262 400 сум, за те же дни сентября — 184 000 сум: на 43% больше». */
export type GoalComparison = ApiSchema<'GoalComparison'>;
/** «По этим тратам с 1 октября — …, за те же дни сентября — …: уже на 53% меньше». */
export type CombinedComparison = NonNullable<ApiSchema<'CombinedComparison'>>;
/** «Уже отменено», «Напомнить» or no answer yet. */
export type SubscriptionAnswer = ApiSchema<'SubscriptionAnswer'> | null;
export type GoalSubscription = ApiSchema<'GoalSubscription'>;
/** A goal after the audit with how it goes today. */
export type Goal = ApiSchema<'AuditGoal'>;
/** `GET /api/audits/current`: the audit of the month before today. */
export type Audit = ApiSchema<'AuditView'>;
/** `GET /api/goals`: the goals counting today — «Цели после ревизии» on Home. */
export type Goals = ApiSchema<'GoalsView'>;

/** One press on a candidate: «Нужно / Лишнее» (null takes the mark back) or «Вдвое меньше / Отказаться». */
export type CandidateChange = { decision: AuditDecision | null } | { goal: GoalChoice };
