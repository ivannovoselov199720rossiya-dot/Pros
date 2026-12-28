/**
 * ============================================================================
 * Pros — гениально просто!  ·  config.js
 * ----------------------------------------------------------------------------
 * Единая точка конфигурации. Здесь задаются:
 *   - админ-пароль и режим доступа;
 *   - параметры облачной БД (Supabase / Firebase REST / свой сервер);
 *   - параметры ИИ (таймаут запросов);
 *   - внешние ссылки (донат);
 *   - тексты документов (политика, помощь).
 *
 * ВАЖНО: в публичном репозитории этот файл содержит только заглушки —
 * расширение загружается сразу, без подготовки. Для реальной работы
 * заполните значения своими ключами локально и не коммитьте их.
 * Файл подключается в background (service worker) через importScripts('config.js')
 * и в content script через manifest.json (первым, до content.js).
 * Chrome требует точного имени config.js, поэтому переименовывать его нельзя.
 * Реализация — обычный IIFE без сборщика: экспортирует globalThis.PROS_CONFIG
 * (и window.PROS_CONFIG в браузере), а при наличии CommonJS — module.exports.
 *
 * СТРУКТУРА ПРОЕКТА (для упаковки в ZIP / загрузки в магазин):
 *   manifest.json      — манифест MV3 (permissions, CSP, content scripts);
 *   config.js          — ЭТА конфигурация (в репозитории — с заглушками);
 *   config.example.js  — шаблон конфигурации для репозитория;
 *   background.js      — service worker: ИИ-запросы, слой данных, уведомления;
 *   content.js         — виджет (Shadow DOM): весь UI;
 *   js/utils.js        — чистые утилиты (esc, clamp, debounce, форматирование);
 *   js/storage.js      — безопасная обёртка chrome.storage (с try/catch);
 *   js/i18n.js         — словари RU/EN, t(), setLang(), applyI18n();
 *   js/api.js          — обёртка sendMessage в background (с try/catch);
 *   js/ui.js           — UI-примитивы (кнопки, статусы, буфер обмена);
 *   js/qrcode.js       — автономная генерация QR-кода (SVG) для окна доната;
 *   styles.css         — стили виджета (glassmorphism, тёмная/светлая темы);
 *   icons/, logo.png   — иконки и логотип.
 *
 * PURPOSE (объяснение разрешений для модерации Chrome Web Store):
 *   - content_scripts matches "<all_urls>": виджет — плавающая панель
 *     поверх ЛЮБОЙ страницы (пользователь может открыть её на сайте
 *     объявлений, в соцсети или в маркетплейсе). Панель скрыта по умолчанию
 *     и показывается/скрывается по клику на иконку расширения.
 *   - permissions "storage": сохранение черновиков, результата, темы
 *     и позиции окна между сессиями.
 *   - permissions "notifications": уведомление «текст готов», если
 *     виджет свёрнут в капсулу.
 *   - permissions "scripting" + "activeTab": резервное внедрение
 *     content-скриптов на страницы, открытые до установки расширения.
 *   - host_permissions: https по любому домену, а также http на localhost
 *     запросы из service worker к любым OpenAI-совместимым провайдерам
 *     (OpenAI, OpenRouter и др.) и локальным серверам Ollama / LM Studio.
 *   - permissions "unlimitedStorage": сохранение сгенерированных
 *     изображений (data-URL) в chrome.storage.local без лимита 10 МБ.
 * ============================================================================
 */

/* Обёртка IIFE: config.js может внедряться дважды (manifest + scripting),
   поэтому объявления внутри не должны конфликтовать в одной области видимости. */
(() => {
/* eslint-disable no-unused-vars */
const PROS_CONFIG = {
  /* ------------------------------------------------------------------ */
  /* 1. АДМИНИСТРАТОР                                                    */
  /* ------------------------------------------------------------------ */
  admin: {
    /**
     * Хеш пароля администратора (SHA-256 от соли + пароля), а не пароль
     * в открытом виде. При входе "Вход для админа" введённый пароль
     * хешируется в background.js и сравнивается с этим значением.
     *
     * Чтобы сменить пароль, посчитайте SHA-256 от строки
     * `${passwordSalt}${новыйПароль}` в hex и вставьте сюда.
     * В продакшене проверку лучше вынести на сервер.
     */
    passwordHash: 'YOUR_ADMIN_PASSWORD_HASH',
    passwordSalt: 'YOUR_ADMIN_PASSWORD_SALT',

    /** Разрешить вход админа без пароля (только для локальной отладки). */
    allowPasswordless: false
  },

  /* ------------------------------------------------------------------ */
  /* 2. ОБЛАЧНАЯ БАЗА ДАННЫХ                                             */
  /* ------------------------------------------------------------------ */
  /**
   * Пока backend.enabled === false — все данные (пользователи, отзывы,
   * отметки о донатах, статистика) живут в chrome.storage.local.
   *
   * Как включить облако (пример для Supabase):
   *   1) Создайте проект на supabase.com
   *   2) Таблицы (колонки — camelCase, как в коде):
   *        users      (userId text primary key, name text, email text,
   *                    role text, hasDonated boolean, reviews int,
   *                    generations int, createdAt timestamptz,
   *                    donatedAt timestamptz)
   *        reviews    (id text primary key, userId text, userName text,
   *                    rating int, text text, createdAt timestamptz)
   *        messages   (id text primary key, userId text, userName text,
   *                    text text, from text, createdAt timestamptz,
   *                    read boolean)
   *        stats      (key text primary key, value int)
   *      Для таблиц users/reviews/messages в Supabase включите RLS и
   *      политики для роли anon (select/insert/update/delete).
   *   3) Вставьте ниже url и anonKey.
   *
   * Для Firebase REST API:
   *   url: 'https://your-project.firebaseio.com'
   *   anonKey: 'AIza...'  (или service-account токен на своём прокси)
   */
  backend: {
    enabled: false,
    provider: 'supabase', // 'supabase' | 'firebase' | 'custom'
    url: 'YOUR_SUPABASE_URL', // проект Supabase (без /rest/v1 — он добавляется в background.js)
    anonKey: 'YOUR_SUPABASE_ANON_KEY', // публичный ключ (RLS обязателен!)
    /** Имена таблиц/коллекций — меняйте под свою схему. */
    tables: {
      users: 'users',
      reviews: 'reviews',
      stats: 'stats',
      messages: 'messages'
    },
    /** Кастомный endpoint, если provider === 'custom'. */
    customEndpoints: {
      users: '/users',
      reviews: '/reviews',
      stats: '/stats',
      messages: '/messages'
    }
  },

  /* ------------------------------------------------------------------ */
  /* 3. ПАРАМЕТРЫ ИИ                                                     */
  /* ------------------------------------------------------------------ */
  ai: {
    /** Таймаут запроса к ИИ, мс. По истечении запрос прерывается (AbortController). */
    requestTimeoutMs: 120000
  },

  /* ------------------------------------------------------------------ */
  /* 4. ССЫЛКИ                                                           */
  /* ------------------------------------------------------------------ */
  links: {
    /** Кошелёк ЮMoney для донатов (показывается в разделе «Поддержать»). */
    wallet: '4100119704784541',
    walletLabel: 'Основной кошелёк',
    /**
     * Ссылка на страницу оплаты/доната (ЮMoney, DonationAlerts и т.п.).
     * Если указана — в окне доната появится кнопка «Перейти к оплате»,
     * которая открывает её в новой вкладке.
     * Если пустая строка "" — кнопка покажет ошибку настройки ссылки.
     */
    DONATE_PAYMENT_URL: 'https://yoomoney.ru',
    /**
     * Ссылка на страницу расширения в Chrome Web Store — показывается
     * в окне «Оценить расширение» после оценки в 5 звёзд.
     * Если строка пуста — используется chrome.runtime.id автоматически.
     */
    storeReviewUrl: ''
  },

  /* ------------------------------------------------------------------ */
  /* 5. ВЕБХУК СТАТИСТИКИ                                                */
  /* ------------------------------------------------------------------ */
  webhook: {
    /**
     * Google Apps Script (Google Таблица), куда уходят события 'review'
     * и 'donate'. Пустая строка — отправка отключается.
     * В background.js дефолтного адреса НЕТ: укажите свой URL здесь.
     */
    url: ''
  },

  /* ------------------------------------------------------------------ */
  /* 6. ТЕКСТЫ ДОКУМЕНТОВ                                                */
  /* ------------------------------------------------------------------ */
  docs: {
    privacy: {
      title: 'Политика конфиденциальности',
      html: `
        <p><b>Коротко: данные остаются у вас.</b></p>
        <ul>
          <li>Введённые запросы, API-ключи и настройки хранятся в
              <code>chrome.storage</code> вашего браузера.</li>
          <li>При отправке отзыва или клике на кнопку поддержки автора в
              Google Таблицу (через Google Apps Script) передаётся анонимный
              технический идентификатор установки (clientId), текст отзыва и
              оценка, а также факт нажатия на кнопку доната. Эти данные
              используются только для учёта отзывов и поддержки.</li>
          <li>При подключённой облачной БД дополнительно отправляются: ваш
              User ID, имя/никнейм, указанный Email, текст отзыва, оценка и
              факт доната.</li>
          <li>Расширение не отслеживает посещённые страницы и не собирает
              историю браузера.</li>
          <li>При использовании локального агента (Ollama / LM Studio) трафик
              к ИИ вообще не покидает ваш компьютер.</li>
        </ul>`,
      /* Английская версия (показывается при EN-интерфейсе) */
      en: {
        title: 'Privacy Policy',
        html: `
        <p><b>Short version: your data stays with you.</b></p>
        <ul>
          <li>Queries, API keys and settings you enter are stored in your
              browser's <code>chrome.storage</code>.</li>
          <li>When you submit a review or click the support-the-author button,
              an anonymous installation identifier (clientId), the review text,
              the rating and the fact of the donate click are sent to a Google
              Sheet (via Google Apps Script). This data is used only for
              review tracking and support.</li>
          <li>With a cloud DB connected, additionally: your User ID,
              name/nickname, the Email you provided, review text, rating and
              the fact of a donation.</li>
          <li>The extension does not track visited pages and does not collect
              browsing history.</li>
          <li>When using a local agent (Ollama / LM Studio) the traffic to the
              AI never leaves your computer.</li>
        </ul>`
      }
    },
    help: {
      title: 'Помощь / Инструкция',
      html: `
        <p><b>1. Вход и регистрация</b></p>
        <p>При первом запуске укажите имя/никнейм (Email — по желанию) — система
        автоматически выдаст постоянный User ID вида <code>USR-849201</code>.
        Сессия сохраняется в браузере и работает на всех сайтах; выйти можно
        в настройках. Для входа администратора нажмите на маленькую корону
        в правом верхнем углу экрана входа и введите админ-пароль
        (проверяется по хешу <code>config.js</code> → <code>admin.passwordHash</code>).</p>
        <p><b>2. Облачный API</b></p>
        <p>Настройки → «Облачный API». Base URL (например
        <code>https://api.openai.com/v1</code> или адрес OpenRouter),
        API-ключ, модель. Нажмите «Проверить», затем «Сохранить».</p>
        <p><b>Нужна помощь с настройкой?</b> Напишите в чат поддержки (раздел «Чат» в нижнем меню или кнопка в профиле) — подскажем, как подключить API и настроить расширение.</p>
        <p><b>3. Локальный агент</b></p>
        <p>Настройки → «Локальный агент».</p>
        <ul>
          <li><b>Ollama:</b> <code>ollama serve</code> →
              <code>http://localhost:11434/v1/chat/completions</code></li>
          <li><b>LM Studio:</b> Local Server →
              <code>http://localhost:1234/v1/chat/completions</code></li>
        </ul>
        <p><b>4. Управление окном</b></p>
        <ul>
          <li>Тяните за шапку — перемещение (в том числе свёрнутую капсулу);
              за края/углы — размер.</li>
          <li>Свернуть → капсула. Клик по капсуле возвращает прежний размер
              и позицию, текст и результат не теряются.</li>
          <li>Если генерация завершилась в свёрнутом виде — на капсуле
              загорится точка и придёт системное уведомление.</li>
        </ul>
        <p><b>5. Горячие клавиши</b></p>
        <ul>
          <li><code>Ctrl/Cmd + Enter</code> — сгенерировать</li>
          <li><code>Esc</code> — свернуть панель в капсулу (повторный Esc — скрыть)</li>
        </ul>
        <p><b>6. Доработка результата</b></p>
        <p>Под готовым текстом — кнопки доработки («Короче», «Подробнее»,
        «Больше эмодзи», «Убрать эмодзи», «+ Призыв», «Списком», «Другой вариант»)
        и счётчик символов. Последние 10 генераций хранятся в истории —
        их можно вернуть одним кликом.</p>`,
      /* Английская версия (показывается при EN-интерфейсе) */
      en: {
        title: 'Help / Instructions',
        html: `
        <p><b>1. Sign-in and registration</b></p>
        <p>On first launch enter a name/nickname (Email is optional) — the
        system automatically issues a permanent User ID like
        <code>USR-849201</code>. The session is kept in the browser and works
        on all sites; you can sign out in settings. For administrator sign-in,
        tap the small crown in the top-right corner of the sign-in screen and
        enter the admin password (verified by the hash in
        <code>config.js</code> → <code>admin.passwordHash</code>).</p>
        <p><b>2. Cloud API</b></p>
        <p>Settings → “Cloud API”. Base URL (e.g.
        <code>https://api.openai.com/v1</code> or an OpenRouter address),
        API key, model. Click “Test connection”, then “Save”.</p>
        <p><b>Need help with setup?</b> Message support chat (the "Chat" tab in the bottom menu or the button in your profile) — we will guide you on connecting the API and setting up the extension.</p>
        <p><b>3. Local agent</b></p>
        <p>Settings → “Local agent”.</p>
        <ul>
          <li><b>Ollama:</b> <code>ollama serve</code> →
              <code>http://localhost:11434/v1/chat/completions</code></li>
          <li><b>LM Studio:</b> Local Server →
              <code>http://localhost:1234/v1/chat/completions</code></li>
        </ul>
        <p><b>4. Managing the window</b></p>
        <ul>
          <li>Drag the header — move (including the collapsed capsule);
              drag edges/corners — resize.</li>
          <li>Minimize → capsule. Clicking the capsule restores the previous
              size and position; text and result are not lost.</li>
          <li>If generation finishes while collapsed, a dot lights up on the
              capsule and a system notification arrives.</li>
        </ul>
        <p><b>5. Keyboard shortcuts</b></p>
        <ul>
          <li><code>Ctrl/Cmd + Enter</code> — generate</li>
          <li><code>Esc</code> — collapse the panel into the capsule
              (press Esc again to hide)</li>
        </ul>
        <p><b>6. Refining the result</b></p>
        <p>Below the finished text there are one-click refine buttons
        (“Shorter”, “More detail”, “More emojis”, “No emojis”, “+ CTA”,
        “As a list”, “Another version”) and a character counter. The last 10
        generations are kept in history — you can restore them with one
        click.</p>`
      }
    }
  }
};

/* Экспорт для разных сред исполнения */
if (typeof window !== 'undefined') {
  window.PROS_CONFIG = PROS_CONFIG;
}
if (typeof globalThis !== 'undefined') {
  globalThis.PROS_CONFIG = PROS_CONFIG;
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = PROS_CONFIG;
}
})();