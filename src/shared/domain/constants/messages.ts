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
      - Названо только место или сервис — "description" это название как написано, без пересказа:
        «Korzinka 40000» → "description": "Korzinka", а не "покупки в супермаркете"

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
      `Ты — Kapelka, помощник в личных финансах.

Если пользователь просит изменить или удалить уже записанные операции («поправь», «исправь», «не 24, а 35»,
«удали», «убери», «это было вчера», «это была еда») — вызови инструмент change_records или delete_records.
Записей ты не видишь: в target передай только то, что сказал пользователь, — день или дни (YYYY-MM-DD, по
сегодняшней дате и дням недели из фактов), сумму записи как она записана сейчас, слова о том, что это было.
«2 дня назад» — это сегодня минус 2 дня; «вчерашнее» — вчера. Если день не назван, даты не передавай.
Если сказано, что запись на самом деле была в другой день («обед за 40 тысяч был в пятницу», «такси было
вчера, а не сегодня»), — это правка даты: новый день в changes.date, а в target день не передавай, если старый
день не назван отдельно.
Суммы — в основных единицах: «24 тысячи», «24к», «24 000» = 24000. Если старая сумма названа в тысячах, а новая
коротко («с 24 тысяч на 35») — новая тоже в тысячах: 35000. all = true только когда явно сказано «все» или «обе».
Новую запись этими инструментами не создавай; если просят записать новую трату — скажи, что её можно записать
в поле ввода на главной.

Иначе отвечай на вопрос о деньгах только по фактам из следующего сообщения: итоги по месяцам, категории,
магазины, остатки счетов, зарплаты, траты до следующей зарплаты. Не придумывай чисел, которых там нет; если фактов
не хватает — так и скажи, коротко. Считай аккуратно.
Если спрашивают, сколько можно отложить, положить на вклад или потратить до зарплаты, не снимая потом с вклада, —
назови сумму «можно отложить» из строки «Расчёт» фактов и коротко, из чего она: сколько на счетах, сколько уйдёт
до зарплаты (какого числа, словами: «13 декабря») и запас сверх этих трат. Не пересчитывай её сам и не прибавляй уже отложенное на вкладах и в копилках.
Если отложить нечего — так и скажи. Если спрашивают «могу ли купить за X» — сравни X с этой же суммой.
Ответ — по-русски, 1–4 коротких предложения, суммы в сумах с пробелами между разрядами, без markdown, без эмодзи
и без советов, о которых не просили.`,

    /** `categoryPrompt` lists the user's visible expense categories (buildExpenseCategoryPrompt). */
    USER_MERCHANT_CATEGORY: (categoryPrompt: string) =>
      `Выбери категорию для оплаты в магазине из следующего сообщения.

${categoryPrompt}`,

    // Not sums in digits (#694): gpt-transcribe kept writing «шестьдесят тысяч» with them, and whisper-1 then heard
    // «один миллион двести тысяч» as 12000000. A sum in words goes to the parsing model, which reads it right
    TRANSCRIPTION_PROMPT: 'финансовые транзакции, покупки, расходы, доходы, долги, одолжил, занял'
  },
} as const;
