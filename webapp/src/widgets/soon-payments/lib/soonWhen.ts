/** «Сегодня», «Завтра», «Через 2 дня», «Через 5 дней» — as iOS `RegularSoon.when`. */
export function soonWhen(daysAhead: number): string {
  if (daysAhead <= 0) return 'Сегодня';
  if (daysAhead === 1) return 'Завтра';
  const tens = daysAhead % 100;
  const ones = daysAhead % 10;
  const word = tens >= 11 && tens <= 14 ? 'дней' : ones === 1 ? 'день' : ones >= 2 && ones <= 4 ? 'дня' : 'дней';
  return `Через ${daysAhead} ${word}`;
}
