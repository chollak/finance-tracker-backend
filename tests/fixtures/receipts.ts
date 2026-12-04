/**
 * Made-up texts of bank receipts (#629), laid out as the phone reads the real ones: PDFKit gives a PDF's lines, Vision
 * gives a picture's rows — the pieces of one row joined by a tab, left to right (`…Photo`, the layout of the three
 * real pictures). Names, cards, numbers and amounts are invented; real receipts never enter the repository.
 */
export const RECEIPTS = {
  /** Payme, PDF: each label on its line, the value on the next. */
  paymeTransfer: [
    'Перевод между картами',
    '12/11/2026, 14:05:33',
    'Карта отправителя',
    '**1111 · Иван И.',
    'Карта получателя',
    '**2222 · Пётр П.',
    'Комиссия',
    '0.00 сум',
    'Сумма перевода',
    '2 000.00 сум',
    'Итого',
    '2 000.00 сум',
    'Статус: Перевод отправлен',
    'Платёжная организация АО "Payme"',
    'Номер квитанции',
    '3fa9c0d2e1b4a7',
  ].join('\n'),

  /** The same Payme receipt as rows of a screenshot: label and value on one line. */
  paymeTransferOneLine: [
    'Перевод между картами',
    '12/11/2026, 14:05:33',
    'Карта отправителя **1111 · Иван И.',
    'Карта получателя **2222 · Пётр П.',
    'Комиссия 0.00 сум',
    'Сумма перевода 2 000.00 сум',
    'Итого 2 000.00 сум',
    'Статус: Перевод отправлен',
    'Платёжная организация АО "Payme"',
    'Номер квитанции 3fa9c0d2e1b4a7',
  ].join('\n'),

  /** Payme with a fee of 1%: the total is above the amount of the transfer. */
  paymeTransferWithFee: [
    'Перевод между картами',
    '13/11/2026, 09:00:00',
    'Карта отправителя **1111 · Иван И.',
    'Карта получателя **4444 · Пётр П.',
    'Комиссия 100.00 сум',
    'Сумма перевода 10 000.00 сум',
    'Итого 10 100.00 сум',
    'Статус: Перевод отправлен',
    'Платёжная организация АО "Payme"',
    'Номер квитанции a1b2c3',
  ].join('\n'),

  /** Uzum, PDF of a payment for a service: «label: value» lines, the supplier's name first. */
  uzumPayment: [
    'Uzum Bank',
    'OOO "DEMO SERVICE"',
    'Пункт обслуживания: DEMO SERVICE TASHKENT',
    'Терминал: 90000001',
    'Время создания: 03.12.2026 09:15:02',
    'Время оплаты: 03.12.2026 09:15:04',
    'Карта: 4466 13** **** 0455',
    'Стоимость услуги: 2 500.00 сум',
    'Сумма платежа: 2 500.00 сум',
  ].join('\n'),

  /** Alif, a picture: Vision's lines, each label above its value, the stamp at the top. */
  alifTransfer: [
    'ИСПОЛНЕНО',
    'Отправитель',
    'Иван И. UZCARD**1111',
    'Получатель',
    'Пётр П. UZCARD**3333',
    'Номер транзакции',
    '123456789012',
    'Дата и время',
    '05.12.2026 18:40',
    'Сумма',
    '8 000 сум',
    'Комиссия',
    '0%',
    'Итого',
    '8 000 сум',
  ].join('\n'),

  /** The same Alif receipt with Vision's observations joined into rows by the phone. */
  alifTransferRows: [
    'ИСПОЛНЕНО',
    'Отправитель Иван И. UZCARD**1111',
    'Получатель Пётр П. UZCARD**3333',
    'Номер транзакции 123456789012',
    'Дата и время 05.12.2026 18:40',
    'Сумма 8 000 сум',
    'Комиссия 0%',
    'Итого 8 000 сум',
  ].join('\n'),

  /**
   * Payme, a picture as the phone sends its rows: a card's label on a row of its own and the card under it (the
   * card's brand on its row), short labels with their value on one row after a tab, the receipt number wrapped onto a
   * row of its own.
   */
  paymeTransferPhoto: [
    'Перевод между картами',
    '12/11/2026, 14:05:33',
    'Карта отправителя',
    '**1111 • Иван И.',
    'Карта получателя',
    '**2222 • Пётр П.\tVISA',
    'Комиссия\t0.00 сум',
    'Сумма перевода\t2 000.00 сум',
    'Итого\t2 000.00 сум',
    'payme',
    'Петрова А.Б.',
    'Уполномоченный представитель',
    'Статус\tПеревод отправлен',
    'Платёжная организация\tAO "Payme"',
    'Номер квитанции\t3fa9c0d2e1b4a7c5d6e7',
    'f809',
  ].join('\n'),

  /** Uzum, a picture: the supplier's name cut short on the first row, the point of service a number. */
  uzumPaymentPhoto: [
    'OOO DEMO SERVIS T',
    'Пункт обслуживания:\t900000001',
    'Терминал:\t90001',
    'Время создания:\t03.12.2026 09:15:02',
    'Время оплаты:\t03.12.2026 09:15:04',
    'Карта:\t4466 13** **** 0455',
    'Стоимость услуги\t0.00 сум',
    'Сумма платежа:\t2 500.00 сум',
  ].join('\n'),

  /**
   * Alif, a picture: the holder's name and the card are two rows on the right, the label on the left beside the card,
   * so the name comes a row above the label's row.
   */
  alifTransferPhoto: [
    'alif',
    'Иван И.',
    'Отправитель\tUZCARD**1111',
    'Пётр П.',
    'Получатель\tUZCARD**3333',
    'Номер транзакции\t123456789012',
    'Дата и время\t05.12.2026 18:40',
    'Сумма\t8 000 сум',
    'Комиссия\t0%',
    'Итого\t8 000 сум',
    'AO ALIF TECH',
    'Лицензия ЦБ РУз № 000000',
    'ИНН: 000000000',
    'ЭЛЕКТРОННЫЙ ПЛАТЁЖ',
    'ИСПОЛНЕНО',
  ].join('\n'),

  /** Alif with the name on the label's row and the card wrapped onto the next. */
  alifTransferNameAboveCard: [
    'ИСПОЛНЕНО',
    'Отправитель\tИван И.',
    'UZCARD**1111',
    'Получатель\tПётр П.',
    'UZCARD**3333',
    'Номер транзакции\t123456789012',
    'Дата и время\t05.12.2026 18:40',
    'Сумма\t8 000 сум',
    'Итого\t8 000 сум',
  ].join('\n'),

  /**
   * TBC, PDF with a text layer, as the phone makes it rows (#648): the sender's and the recipient's blocks side by side —
   * one row holds both, apart by a tab; the time a row below its label; PDFKit's object mark beside the order's label.
   */
  tbcOwnTransfer: [
    'Квитанция',
    '№ TBC1234567890UZ',
    'Детали транзакции',
    'Сумма транзакции 1500.00 UZS',
    'Фактическая сумма 1500.00 UZS',
    'Тип транзакции\tПеревод между своими картами',
    'Статус Завершено',
    'Отправитель\tПолучатель',
    'Имя IVANOV I.\tИмя IVANOV I.',
    'Карта 860012******1111\tКарта 986010******2222',
    'Счёт 00000000000000000001\tСчёт',
    'Банк TBC Bank\tБанк Saderat Bank',
    'Создание платежного поручения:\t￼',
    '2026-12-01 10:16:02',
    'Дата/Время транзакции:',
    '2026-12-01 10:15:30',
  ].join('\n'),

  /** The same TBC receipt with every piece on its own line: the sender's block, then the recipient's. */
  tbcOwnTransferLines: [
    'Квитанция',
    '№ TBC1234567890UZ',
    'Детали транзакции',
    'Сумма транзакции 1500.00 UZS',
    'Фактическая сумма 1500.00 UZS',
    'Тип транзакции',
    'Перевод между своими картами',
    'Статус Завершено',
    'Отправитель',
    'Имя IVANOV I.',
    'Карта 860012******1111',
    'Счёт 00000000000000000001',
    'Банк TBC Bank',
    'Получатель',
    'Имя IVANOV I.',
    'Карта 986010******2222',
    'Счёт',
    'Банк Saderat Bank',
    'Создание платежного поручения:',
    '2026-12-01 10:16:02',
    'Дата/Время транзакции:',
    '2026-12-01 10:15:30',
  ].join('\n'),

  /**
   * Uzum Bank, a transfer from the app's «Поделиться или сохранить» (#650): a PDF with English labels, as the phone
   * makes it rows — label\tvalue. Its file name ends with «_uzum.pdf», as the payment's does.
   */
  uzumTransfer: [
    'Sender\t860012******1111',
    'Sender name\tIVANOV IVAN',
    'Receiver\t986010******3333',
    'Receiver name\tPETROV PETR',
    'Transaction ID\t0A1B2C3D-4E5F-6071-8293-A4B5C6D7E8F9',
    'Transaction date\t02.12.2026 18:40:05',
    'Received date\t02.12.2026 18:40:07',
    'Receiver fee\t0.00 UZS',
    'Receiver amount\t125,000.50 UZS',
    'Sender fee\t0.00 UZS',
    'Sender amount\t125,000.50 UZS',
  ].join('\n'),

  /** The same Uzum Bank transfer as PDFKit draws it without rows: every label, then every value. */
  uzumTransferColumns: [
    'Sender',
    'Sender name',
    'Receiver',
    'Receiver name',
    'Transaction ID',
    'Transaction date',
    'Received date',
    'Receiver fee',
    'Receiver amount',
    'Sender fee',
    'Sender amount',
    '860012******1111',
    'IVANOV IVAN',
    '986010******3333',
    'PETROV PETR',
    '0A1B2C3D-4E5F-6071-8293-A4B5C6D7E8F9',
    '02.12.2026 18:40:05',
    '02.12.2026 18:40:07',
    '0.00 UZS',
    '125,000.50 UZS',
    '0.00 UZS',
    '125,000.50 UZS',
  ].join('\n'),
};
