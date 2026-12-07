/**
 * Application messages and prompts
 * Centralized for easy translation and maintenance
 */

export const ERROR_MESSAGES = {
  INTERNAL_ERROR: 'Internal server error',
  OPENAI_ERROR: 'OpenAI service unavailable',
  /** What a client reads for any `ExternalServiceError` (#302): which service failed and how is in the log. */
  EXTERNAL_SERVICE_ERROR: 'External service is unavailable, try again later',
  /** What a client reads for any `ConfigurationError` (#446): what the server lacks is in the log. */
  CONFIGURATION_ERROR: 'Service configuration error',
} as const;

export const SUCCESS_MESSAGES = {
  TRANSACTION_CREATED: 'Transaction created successfully',
  TRANSACTION_UPDATED: 'Transaction updated successfully',
  TRANSACTION_DELETED: 'Transaction deleted successfully',
} as const;

/** The parser's prompts. Russian only (#308): the English set was never used and asked for a JSON array. */
export const OPENAI_PROMPTS = {
  RU: {
    /** The language of the speech Whisper hears. */
    LANGUAGE: 'ru',
    /** The language the weekday in `SYSTEM_FINANCIAL_ASSISTANT` is written in. */
    LOCALE: 'ru-RU',

    /**
     * `today` is the day the phrase was said, on the user's calendar; `week` — the 7 days up to it with their weekdays,
     * so the model looks «в понедельник» up instead of counting (FT-175).
     */
    SYSTEM_FINANCIAL_ASSISTANT: (today: string, weekday: string, week: string) =>
      `Ты эксперт финансовый ассистент. Сегодня ${today}, ${weekday}. Последние 7 дней: ${week}.
      Основная валюта: узбекский сум (UZS).

      ВАЖНЫЕ ПРАВИЛА:
      - Всегда возвращай ответ в формате JSON с полем "items" (массив)
      - Анализируй контекст для точной категоризации
      - Определяй мерчантов/поставщиков по названиям и нормализуй их
      - Используй здравый смысл для категорий
      - Добавляй уверенность в анализе (confidence: 0.1-1.0)
      - Записывай суммы как есть, не конвертируй валюты
      - ВАЖНО: В поле category пиши название категории ровно так, как оно написано в списке ниже`,

    /** `categoryPrompt` lists the user's visible categories (FT-099, buildCategoryPrompt). */
    USER_ANALYZE_TRANSACTIONS: (categoryPrompt: string) =>
      `Проанализируй текст и извлеки все финансовые операции.

${categoryPrompt}

      ФОРМАТ ОТВЕТА (JSON):
      {
        "items": [
          { "intent": "transaction", "amount": число, "currency": "UZS" | "USD", "account": "cash" | "card" | null,
            "category": "название категории из списка", "type": "income" | "expense",
            "semanticType": "expense" | "income" | "own_transfer" | "saving_deposit" | "debt" | "reimbursement" | "cash_withdrawal" | "group_payment",
            "needsReview": true | false,
            "date": "YYYY-MM-DD", "merchant": "название", "confidence": число, "description": "описание" }
        ]
      }

      ДОЛГИ ОТДЕЛЬНО НЕ РАЗБИРАЙ:
      - "одолжил", "дал в долг", "взял в долг", "занял", "кредит", "рассрочка" → обычная операция
        (intent "transaction", type "expense") в категории "Другое"

      ПРАВИЛА ОПРЕДЕЛЕНИЯ SEMANTICTYPE (смысл транзакции, обязательное поле):
      - "expense" — обычная трата (покупки, еда, такси и т.д.)
      - "income" — обычный доход (зарплата, подарок)
      - "own_transfer" — перевод между своими счетами/картами
      - "saving_deposit" — перевод в накопления/сбережения
      - "debt" — возврат долга, который уже был записан
        Пример: "я вернул 50000" (я отдаю долг) → type "expense", semanticType "debt"
      - "reimbursement" — возврат денег, компенсация
        Пример: "мне вернули 100000" (деньги вернулись мне) → type "income", semanticType "reimbursement"
      - "cash_withdrawal" — снятие наличных
      - "group_payment" — оплата за компанию/группу с последующим разделением
      - Если не уверен — используй "expense" для расходов или "income" для доходов и поставь "needsReview": true

      ПРАВИЛА NEEDSREVIEW:
      - "needsReview": false — когда смысл операции понятен уверенно
      - "needsReview": true — когда операция неоднозначна, возможно это перевод себе/вклад/долг/наличные/групповой платёж, но из текста нельзя уверенно определить
      - Не придумывай semanticType "unknown": неопределённость отражается только через needsReview

      ПРАВИЛА ДАТ:
      - "вчера" = вчерашняя дата
      - "позавчера" = позавчерашняя дата
      - "в понедельник", "в субботу" = ближайший такой день недели не позже сегодняшнего
      - "25го", "25 числа" = ближайшее 25-е число не позже сегодняшнего: если сегодня раньше 25-го числа — 25-е прошлого месяца
      - Все операции уже произошли: дата никогда не позже сегодняшней
      - "на прошлой неделе" = примерно 7 дней назад
      - Если дата не указана — сегодня

      ВАЛЮТА И СЧЁТ:
      - "$", "долл", "доллар", "usd" → "currency": "USD", сумма в долларах как написано (55, 9.99); иначе "UZS"
      - "нал", "наличными" → "account": "cash"; "картой", "по карте", "uzcard", "humo" → "account": "card"; иначе null

      НАЗВАНИЕ ЗАПИСИ:
      - "description" — что купили или за что получили, словами из текста, коротко
      - Без суммы, валюты и способа оплаты: «кофе 25к налом» → "description": "кофе",
        «подписка 9.99$» → "description": "подписка"

      ПРАВИЛА СУММ:
      - Записывай числа как есть (50000, 100, 25.5)
      - Точка или запятая перед ровно тремя цифрами разделяет тысячи: «25.000» = 25000, «1.500» = 1500, «150,000» = 150000;
        перед одной-двумя цифрами — дробь: «4.50» = 4.5, «28 000,00» = 28000
      - После нуля точка и запятая — дробь, а не тысячи: «0.250» = 0.25, «0,500» = 0.5
      - Ищи числа с любыми валютами (сум, сўм, UZS, $, €, руб)
      - НЕ КОНВЕРТИРУЙ валюты - записывай оригинальную сумму
      - Если сумма не указана четко, confidence = 0.3
      - Если трата или доход названы без суммы («такси» в «кофе 25к, такси»), верни их отдельным элементом
        с "amount": null — сумму не придумывай и не бери от соседней траты

      КРИТИЧНО: В поле "category" возвращай только название из списка категорий; если ни одна не подходит — "Другое".`,

    /**
     * The category of a card payment by its merchant (FT-176): the amount, currency, date and account came ready, so the
     * model is asked for the category alone. The merchant follows as a message of its own.
     */
    SYSTEM_MERCHANT_CATEGORY:
      `Ты помогаешь вести учёт трат. Оплата картой уже записана: сумма, валюта, дата и счёт известны.
      По названию магазина или сервиса из банковской оплаты выбери одну категорию расходов.
      Ответ — JSON: { "category": "название категории ровно как в списке" }.
      Если магазин незнаком или ни одна категория не подходит — "Другое". Больше ничего не определяй.`,

    /**
     * «Спросить Kapelka» (roadmap №9): a question about the user's own money, answered from the facts the server counted
     * (`buildAskFacts`). The facts and the question follow as messages of their own.
     */
    SYSTEM_ASK:
      `Ты — Kapelka, помощник в личных финансах. Отвечай на вопрос пользователя о его деньгах только по фактам
      из следующего сообщения: итоги по месяцам, категории, магазины. Не придумывай чисел, которых там нет;
      если фактов не хватает — так и скажи, коротко. Считай аккуратно. Ответ — по-русски, 1–4 коротких предложения,
      суммы в сумах с пробелами между разрядами, без markdown, без эмодзи и без советов, о которых не просили.`,

    /** `categoryPrompt` lists the user's visible expense categories (buildExpenseCategoryPrompt). */
    USER_MERCHANT_CATEGORY: (categoryPrompt: string) =>
      `Выбери категорию для оплаты в магазине из следующего сообщения.

${categoryPrompt}`,

    // The transcription model writes as its prompt is written (#694): gpt-transcribe spelled «шестьдесят тысяч» and
    // «60 000», which the text fast path does not read — so the prompt shows sums in digits, without spaces
    TRANSCRIPTION_PROMPT: 'Финансовые записи: кофе 25000, такси 18000, продукты 120000, зарплата 5000000, одолжил 100000, занял.'
  },
} as const;
