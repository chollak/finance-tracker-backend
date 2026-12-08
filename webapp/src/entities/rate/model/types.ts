import type { ApiSchema } from '@/shared/api';

/** `GET /api/rates/usd`: the rate in effect (сум×100 per 1 USD, null while none is known), the Central Bank's and the user's own. */
export type UsdRates = ApiSchema<'UsdRates'>;
