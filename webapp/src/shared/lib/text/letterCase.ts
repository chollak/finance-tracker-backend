/** «Сумма больше …» from «сумма больше …»: the first letter as Russian writes it. */
export function capitalized(text: string): string {
  return text.charAt(0).toLocaleUpperCase('ru-RU') + text.slice(1);
}

/** «машина» from «Машина»: a name inside a sentence, as the server writes it in «Не записал: …». */
export function lowerFirst(text: string): string {
  return text.charAt(0).toLocaleLowerCase('ru-RU') + text.slice(1);
}
