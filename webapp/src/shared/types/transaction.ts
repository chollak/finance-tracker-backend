import type { ApiSchema } from '@/shared/api/schemaTypes';

/** A record as the server answers it (docs/api/openapi.yaml «Transaction», #785). */
export type Transaction = ApiSchema<'Transaction'>;

/**
 * `POST /api/transactions` (docs/api/openapi.yaml «CreateTransactionRequest»): what the Mini App always sends on top
 * of what the server requires.
 */
export type CreateTransactionDTO = ApiSchema<'CreateTransactionRequest'> &
  Required<Pick<ApiSchema<'CreateTransactionRequest'>, 'category' | 'description' | 'amount' | 'userId'>>;
