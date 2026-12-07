import type { components } from './schema';

/**
 * What the server answers, by the name of its schema in docs/api/openapi.yaml (#785): `ApiSchema<'Category'>`. The
 * types come from the generated `schema.ts`; the entities name them for their screens and keep no copies.
 */
export type ApiSchema<Name extends keyof components['schemas']> = components['schemas'][Name];
