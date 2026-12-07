/**
 * «Магазин → категория» (roadmap №4): a card payment or a statement row at this merchant goes to this category of the
 * user — before what corrections taught (FT-184), the merchant's words or the AI. Keyed as payments are looked up
 * (`merchantKey`): «ZZQX 77» and «ZZQX 78» are one merchant.
 */
export interface MerchantRule {
  userId: string;
  merchantKey: string;
  /** The merchant as the user saw it, for the list. */
  merchant: string;
  categoryId: string;
  updatedAt: Date;
}

/** The longest merchant name a rule keeps. */
export const MERCHANT_RULE_NAME_MAX_LENGTH = 100;

export interface MerchantRuleRepository {
  /** The user's rules, newest change first. */
  findByUserId(userId: string): Promise<MerchantRule[]>;
  /** Writes the rule of its merchant, replacing one there was. */
  put(rule: Omit<MerchantRule, 'updatedAt'>): Promise<MerchantRule>;
  /** False when the user has no rule for this key. */
  delete(userId: string, merchantKey: string): Promise<boolean>;
}
