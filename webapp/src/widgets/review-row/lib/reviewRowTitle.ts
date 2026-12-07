import { NBSP } from '@/shared/lib/money';

/** «Проверить · 3», as the iOS app's card (`HomeReview.title`). */
export function reviewRowTitle(count: number): string {
  return `Проверить${NBSP}· ${count}`;
}
