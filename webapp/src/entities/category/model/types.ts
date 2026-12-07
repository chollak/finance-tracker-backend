import type { ApiSchema } from '@/shared/api';

export type CategoryType = ApiSchema<'RecordType'>;

/**
 * A user's category as `GET /api/categories` returns it (FT-099, docs/api/openapi.yaml «StoredCategory»), without
 * the owner: the Mini App shows only the signed-in user's own.
 */
export type Category = Omit<ApiSchema<'StoredCategory'>, 'userId'>;

/** What the categories screen changes (FT-127): any of the name, the colour and whether it is hidden. */
export type CategoryPatch = Partial<Pick<Category, 'name' | 'color' | 'isHidden'>>;

/** A category the user adds (FT-127). */
export type NewCategory = Pick<Category, 'type' | 'name' | 'color'>;
