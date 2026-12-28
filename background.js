/**
 * ============================================================================
 * Pros — гениально просто!  ·  background.js  (Service Worker, MV3)
 * ----------------------------------------------------------------------------
 * Зоны ответственности:
 *   1. Клик по иконке  -> показать/скрыть панель на вкладке.
 *   2. Запросы к ИИ    -> облачный API и локальный агент (обход CORS,
 *                         ключ не светится в DOM страницы).
 *   3. chrome.notifications.
 *   4. Слой данных      -> локальное хранилище ИЛИ облачная БД (config.js).
 *      Всё, что касается пользователей/отзывов/донатов/статистики,
 *      идёт через единый API storeData(), который сейчас работает с
 *      chrome.storage.local, а при заполнении PROS_CONFIG.backend
 *      автоматически переключается на REST (Supabase / Firebase / свой сервер).
 * ============================================================================
 */

'use strict';

/* config.js объявляет глобальную переменную PROS_CONFIG.
   Service worker MV3 по умолчанию classic — импортируем его синхронно.
   Если расширение когда-нибудь переведут на "type": "module",
   замените этот вызов на: import './config.js'; */
try {
  importScripts(chrome.runtime.getURL('config.js'));
} catch (err) {
  console.error('[Pros] Не удалось загрузить config.js:', err);
}
/* ВАЖНО: именно let, а не const — ниже CFG переприсваивается с дефолтами. */
let CFG = globalThis.PROS_CONFIG;

/* Значения по умолчанию, если config.js по какой-то причине не загрузился. */
const DEFAULT_CONFIG = {
  admin: {
    /* Хеш и соль задаются только в config.js. */
    passwordHash: '',
    passwordSalt: '',
    allowPasswordless: false
  },
  backend: {
    /* Актуальные url/anonKey задаются только в config.js. */
    enabled: false,
    provider: 'supabase',
    url: '',
    anonKey: '',
    tables: { users: 'users', reviews: 'reviews', stats: 'stats', messages: 'messages' },
    customEndpoints: {
      users: '/users',
      reviews: '/reviews',
      stats: '/stats',
      messages: '/messages'
    }
  },
  links: {},
  docs: {}
};
/* Глубокий merge: если в config.js не хватает вложенных полей,
   дефолты не теряются. */
CFG = {
  ...DEFAULT_CONFIG,
  ...(CFG || {}),
  admin: { ...DEFAULT_CONFIG.admin, ...(CFG?.admin || {}) },
  backend: {
    ...DEFAULT_CONFIG.backend,
    ...(CFG?.backend || {}),
    tables: { ...DEFAULT_CONFIG.backend.tables, ...(CFG?.backend?.tables || {}) },
    customEndpoints: {
      ...DEFAULT_CONFIG.backend.customEndpoints,
      ...(CFG?.backend?.customEndpoints || {})
    }
  },
  links: { ...(CFG?.links || {}) },
  docs: { ...(CFG?.docs || {}) }
};

const DEFAULT_SETTINGS = {
  provider: 'cloud', // 'cloud' | 'local'
  cloudUrl: 'https://api.openai.com/v1',
  apiKey: '',
  cloudModel: 'gpt-4o-mini',
  imageModel: '', // модель генерации изображений (необязательно)
  localUrl: 'http://localhost:11434/v1/chat/completions',
  localImageUrl: '', // Automatic1111 / Forge (необязательно)
  localModel: 'llama3.1'
};

const DEFAULT_TEMPERATURE = 0.4;

const CONTENT_FILES = [
  'config.js',
  'js/utils.js',
  'js/storage.js',
  'js/i18n.js',
  'js/api.js',
  'js/ui.js',
  'js/qrcode.js',
  'content.js'
];

const REQUEST_TIMEOUT = CFG.ai?.requestTimeoutMs || 120000;

/* ==========================================================================
 * ВЕБХУК СТАТИСТИКИ (Google Apps Script → Google Таблица)
 * ----------------------------------------------------------------------------
 * Сюда уходят два события: 'review' (оценка + отзыв) и 'donate' (донат).
 * Тело запроса — JSON: { userId, event, rating, comment, amount, sentAt }.
 *
 * ВАЖНО: fetch выполняется именно здесь, в service worker, а не в content
 * script. Content script наследует CORS-политику чужой страницы, и Apps
 * Script такой запрос отклонил бы; у service worker'а с host_permissions
 * на https по любому домену ограничений нет.
 * Content-Type намеренно text/plain — это «простой» запрос без preflight,
 * который Apps Script умеет принимать.
 * ========================================================================== */
/* Значение по умолчанию пустое: вебхук задаётся только в config.js
   (webhook.url). Пустая строка — отправка статистики отключается. */
const WEBHOOK_URL = String(CFG.webhook?.url || '').trim();

/* Явный дефолт для генерации изображений: НЕ текстовая модель. */
const DEFAULT_IMAGE_MODEL = 'gpt-image-1';

/* ==========================================================================
 * ЛОКАЛИЗАЦИЯ СООБЩЕНИЙ BACKGROUND
 * ----------------------------------------------------------------------------
 * Все пользовательские сообщения об ошибках/результатах формируются на
 * языке интерфейса. Язык приходит в payload.lang из content script
 * (добавляет обёртка send() в js/api.js) или читается из storage.local.
 * ========================================================================== */

/** Язык по умолчанию для сообщений (используется, если lang не передан). */
async function detectLang() {
  try {
    const { prosLang } = await chrome.storage.local.get('prosLang');
    return prosLang === 'en' ? 'en' : 'ru';
  } catch {
    return 'ru';
  }
}

/** Нормализация языка из payload (или дефолт). */
function pickLang(payload) {
  return payload?.lang === 'en' ? 'en' : 'ru';
}

/** Язык текущего обрабатываемого сообщения (для функций без payload). */
let currentLang = 'ru';

/** Локализованное сообщение: T('ключ') — ru по умолчанию, en из словаря. */
function T(key, lang) {
  const s = MESSAGES[lang === 'en' ? 'en' : 'ru'];
  return s?.[key] || MESSAGES.ru[key] || key;
}

/** Словари сообщений background: { ru: {...}, en: {...} }. */
const MESSAGES = {
  ru: {
    // Вебхук статистики
    webhookNotConfigured: 'WEBHOOK_URL не настроен',
    webhookBadStatus: 'Вебхук ответил {status}',
    networkUnavailable: 'Сеть недоступна',
    // ИИ: запросы и ответы
    emptyModelResponse: 'Модель вернула пустой ответ',
    requestAlreadyFinished: 'Запрос уже завершён',
    noTextToRefine: 'Нет текста для доработки',
    noRefineTask: 'Не задано задание',
    visionUnsupported:
      'Выбранная модель не поддерживает анализ фото. Опишите товар текстом или выберите vision-модель.',
    photoDescribeFallback:
      'Опиши, что изображено на фото, и составь продающее объявление.',
    // Валидация URL
    urlLocalInvalid:
      'Недопустимый URL локального агента: разрешены https:// или http://localhost / http://127.0.0.1',
    urlApiInvalid: 'Недопустимый URL API: разрешён только протокол https://',
    urlLocalImg2ImgInvalid: 'Недопустимый URL локального агента (img2img)',
    urlLocalImgInvalid: 'Недопустимый URL локального генератора фото',
    imgLocalTextOnly:
      'Локальный сервер текста (Ollama/LM Studio) не умеет создавать фото. Укажите URL Automatic1111/Forge (порт 7860) в настройках или переключитесь на Облачный API',
    urlApiImagesInvalid: 'Недопустимый URL API для генерации изображений',
    urlApiImagesEditInvalid: 'Недопустимый URL API для редактирования изображений',
    // Изображения
    imgEmptyPrompt: 'Опишите, что нужно нарисовать',
    imgBadSize: 'Некорректный размер изображения (допустимо 64–4096 px)',
    imgBadSource: 'Некорректный формат исходного фото',
    imgDownloadFailed: 'не удалось скачать изображение',
    localEmptyResponse: 'Локальный агент вернул пустой ответ',
    // Ping / соединения
    pingOk: 'Соединение установлено',
    // humanizeError
    abortTimeout: 'Запрос остановлен или превышено время ожидания ({wait}). Попробуйте ещё раз или смените модель.',
    waitLocal: '5 мин',
    waitCloud: '2 мин',
    err401: 'Неверный API-ключ (401). Проверьте ключ в настройках ИИ.',
    err403:
      'Ошибка доступа по региону (403): включите VPN или укажите адрес совместимого прокси/локального агента в настройках.',
    err429:
      'Слишком много запросов или закончился баланс (429). Подождите минуту либо проверьте тариф провайдера.',
    err404:
      'Адрес или модель не найдены (404). Проверьте Base URL и точное название модели в настройках.',
    err400:
      'Запрос отклонён (400). Проверьте, что модель поддерживает chat-completions, и попробуйте другую.',
    err5xx: 'Сервис ИИ временно недоступен ({code}). Повторите позже или смените модель/провайдера.',
    errOther: 'Сервис ИИ вернул ошибку {code}. Попробуйте позже или смените модель.',
    localServerDown:
      'Локальный сервер не отвечает — проверьте, запущена ли Ollama (порт 11434) или LM Studio (порт 1234), и адрес в настройках.',
    apiUnreachable:
      'Не удалось соединиться с API. Проверьте Base URL, интернет-соединение и API-ключ в настройках ИИ.',
    // Уведомления
    notifyTitle: 'Pros — гениально просто!',
    notifyReady: 'Текст объявления готов',
    restrictedTitle: 'Pros недоступен на системных страницах',
    restrictedMessage:
      'Браузер запрещает расширениям работать на системных страницах (chrome://, edge://). Откройте обычный сайт.',
    // Маршрутизация сообщений
    badMessage: 'Некорректное сообщение',
    adminRequired: 'Требуется вход администратора',
    unknownType: 'Неизвестный тип сообщения',
    openUrlInvalid: 'Недопустимый URL',
    // Слой данных
    recordNotFound: 'Запись не найдена',
    dbHttpError: 'БД HTTP {status}: {text}',
    // Авторизация
    adminTooManyAttempts: 'Слишком много попыток входа. Повторите через {wait} с.',
    adminTooManyAttempts30: 'Слишком много попыток входа. Повторите через 30 с.',
    adminWrongPassword: 'Неверный пароль администратора',
    adminName: 'Администратор',
    nameTooShort: 'Имя слишком короткое',
    nameTooLong: 'Имя слишком длинное',
    badEmail: 'Некорректный Email',
    // Отзывы / донат
    loginFirst: 'Сначала войдите',
    ratingRange: 'Оценка от 1 до 5',
    reviewTooShort: 'Отзыв слишком короткий',
    // Чат поддержки
    emptyMessage: 'Пустое сообщение',
    messageTooLong: 'Сообщение слишком длинное',
    noRecipient: 'Не указан получатель',
    noUser: 'Не указан пользователь',
    // Учётная запись
    adminAccountProtected: 'Учётная запись администратора не удаляется'
  },

  en: {
    webhookNotConfigured: 'WEBHOOK_URL is not configured',
    webhookBadStatus: 'Webhook responded {status}',
    networkUnavailable: 'Network unavailable',
    emptyModelResponse: 'The model returned an empty response',
    requestAlreadyFinished: 'The request has already finished',
    noTextToRefine: 'No text to refine',
    noRefineTask: 'No task specified',
    visionUnsupported:
      'The selected model does not support photo analysis. Describe the product in text or choose a vision model.',
    photoDescribeFallback:
      'Describe what is shown in the photo and write a selling ad.',
    urlLocalInvalid:
      'Invalid local agent URL: only https:// or http://localhost / http://127.0.0.1 are allowed',
    urlApiInvalid: 'Invalid API URL: only https:// protocol is allowed',
    urlLocalImg2ImgInvalid: 'Invalid local agent URL (img2img)',
    urlLocalImgInvalid: 'Invalid local photo generator URL',
    imgLocalTextOnly:
      'The local text server (Ollama/LM Studio) cannot create photos. Specify the Automatic1111/Forge URL (port 7860) in settings or switch to Cloud API',
    urlApiImagesInvalid: 'Invalid API URL for image generation',
    urlApiImagesEditInvalid: 'Invalid API URL for image editing',
    imgEmptyPrompt: 'Describe what to draw',
    imgBadSize: 'Invalid image size (64–4096 px allowed)',
    imgBadSource: 'Invalid source photo format',
    imgDownloadFailed: 'failed to download the image',
    localEmptyResponse: 'The local agent returned an empty response',
    pingOk: 'Connection established',
    abortTimeout:
      'The request was stopped or timed out ({wait}). Try again or change the model.',
    waitLocal: '5 min',
    waitCloud: '2 min',
    err401: 'Invalid API key (401). Check the key in AI settings.',
    err403:
      'Regional access error (403): enable a VPN or specify a compatible proxy/local agent address in settings.',
    err429:
      'Too many requests or the balance is exhausted (429). Wait a minute or check the provider plan.',
    err404:
      'Address or model not found (404). Check the Base URL and the exact model name in settings.',
    err400:
      'Request rejected (400). Check that the model supports chat-completions and try another one.',
    err5xx: 'AI service temporarily unavailable ({code}). Try again later or change the model/provider.',
    errOther: 'AI service returned error {code}. Try again later or change the model.',
    localServerDown:
      'The local server is not responding — check that Ollama (port 11434) or LM Studio (port 1234) is running, and the address in settings.',
    apiUnreachable:
      'Failed to connect to the API. Check the Base URL, internet connection and API key in AI settings.',
    notifyTitle: 'Pros — simply genius!',
    notifyReady: 'Your ad text is ready',
    restrictedTitle: 'Pros is unavailable on system pages',
    restrictedMessage:
      'The browser forbids extensions from working on system pages (chrome://, edge://). Open a regular website.',
    badMessage: 'Invalid message',
    adminRequired: 'Administrator sign-in required',
    unknownType: 'Unknown message type',
    openUrlInvalid: 'Invalid URL',
    recordNotFound: 'Record not found',
    dbHttpError: 'DB HTTP {status}: {text}',
    adminTooManyAttempts: 'Too many sign-in attempts. Try again in {wait} s.',
    adminTooManyAttempts30: 'Too many sign-in attempts. Try again in 30 s.',
    adminWrongPassword: 'Wrong administrator password',
    adminName: 'Administrator',
    nameTooShort: 'Name is too short',
    nameTooLong: 'Name is too long',
    badEmail: 'Invalid Email',
    loginFirst: 'Sign in first',
    ratingRange: 'Rating from 1 to 5',
    reviewTooShort: 'Review is too short',
    emptyMessage: 'Empty message',
    messageTooLong: 'Message is too long',
    noRecipient: 'No recipient specified',
    noUser: 'No user specified',
    adminAccountProtected: 'Administrator account cannot be deleted'
  }
};

/**
 * Постоянный уникальный идентификатор пользователя.
 * Хранится в chrome.storage.local и не меняется никогда: ни при выходе
 * из аккаунта, ни при удалении учётной записи, ни при переустановке
 * в пределах одного профиля браузера.
 */
async function getClientId() {
  try {
    const { prosClientId } = await chrome.storage.local.get('prosClientId');
    if (prosClientId) return prosClientId;
    const id =
      globalThis.crypto?.randomUUID?.() || `cid-${Date.now()}-${safeUuid()}`;
    await chrome.storage.local.set({ prosClientId: id });
    return id;
  } catch {
    /* storage недоступен — вернём одноразовый id, чтобы не ронять отправку */
    return `cid-tmp-${Date.now()}`;
  }
}

/**
 * Отправка события в Google Таблицу. Никогда не бросает исключение:
 * сбой вебхука не должен ломать основной сценарий (отзыв/донат).
 */
async function sendToWebhook({ event, rating, comment, amount, userId }, lang) {
  if (!WEBHOOK_URL) return { ok: false, error: T('webhookNotConfigured', lang) };
  const body = {
    userId: userId || (await getClientId()),
    event: event === 'donate' ? 'donate' : 'review',
    rating: rating === undefined || rating === null ? '' : Number(rating) || 0,
    comment: String(comment || '').slice(0, 1000),
    amount: amount === undefined || amount === null ? '' : Number(amount) || 0,
    sentAt: new Date().toISOString(),
    source: 'pros-extension'
  };
  try {
    const res = await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
      redirect: 'error'
    });
    if (!res.ok) return { ok: false, error: T('webhookBadStatus', lang).replace('{status}', res.status) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || T('networkUnavailable', lang) };
  }
}

/** Состояние отзыва пользователя (защита от повторной отправки). */
async function getReviewState() {
  const { prosReviewState } = await chrome.storage.local.get('prosReviewState');
  return prosReviewState && typeof prosReviewState === 'object'
    ? prosReviewState
    : null;
}

async function setReviewState(state) {
  await chrome.storage.local.set({ prosReviewState: state });
  return state;
}
/* Локальные модели (Ollama / LM Studio) с фото-референсом думают дольше —
   даём им до 5 минут, чтобы тяжёлые запросы не обрывались по таймауту. */
const LOCAL_REQUEST_TIMEOUT = Math.max(REQUEST_TIMEOUT, 300000);

/* Активные ИИ-запросы: requestId -> AbortController (кнопка «Остановить»). */
const activeRequests = new Map();

/* ==========================================================================
 * БЕЗОПАСНОСТЬ: АДМИН-СЕССИЯ, БЛОКИРОВКА ВХОДА, URL-ВАЛИДАЦИЯ
 * ----------------------------------------------------------------------------
 * Админ-сессия хранится в chrome.storage.session (TTL 24 часа) и выдаётся
 * лишь после успешной проверки пароля. chrome.storage.local как источник
 * роли для привилегированных команд не используется.
 * ========================================================================== */
const ADMIN_SESSION_TTL = 24 * 60 * 60 * 1000; // 24 часа
const ADMIN_SESSION_KEY = 'prosAdminSession';
let adminSessionToken = null;
let adminSessionAt = 0;
const ADMIN_MAX_ATTEMPTS = 5;
const ADMIN_LOCK_MS = 30000;
let adminFailedAttempts = 0;
let adminLockedUntil = 0;

/** UUID без использования Math.random (запасной вариант, если crypto недоступен). */
function safeUuid() {
  try {
    return globalThis.crypto.randomUUID();
  } catch {
    return `id-${Date.now()}-${Math.floor(performance.now() * 1000)}`;
  }
}

/** SHA-256 (hex) от строки через Web Crypto. */
async function sha256Hex(text) {
  const data = new TextEncoder().encode(String(text));
  const buf = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Проверка пароля администратора по хешу (соль + пароль). */
async function verifyAdminPassword(password) {
  const hash = String(CFG.admin?.passwordHash || '');
  const salt = String(CFG.admin?.passwordSalt || '');
  if (!hash) return false;
  const actual = await sha256Hex(salt + String(password || ''));
  return actual === hash;
}

/** Загрузка сохранённой админ-сессии из chrome.storage.session (переживает сон SW и F5). */
async function loadAdminSession() {
  if (adminSessionToken && adminSessionAt) {
    return { token: adminSessionToken, at: adminSessionAt };
  }
  try {
    const stored = await chrome.storage.session.get(ADMIN_SESSION_KEY);
    const s = stored?.[ADMIN_SESSION_KEY];
    if (s && typeof s.token === 'string' && Number.isFinite(Number(s.at))) {
      adminSessionToken = s.token;
      adminSessionAt = Number(s.at);
      return { token: adminSessionToken, at: adminSessionAt };
    }
  } catch {
    /* storage.session недоступен — остаёмся на памяти */
  }
  return null;
}

async function saveAdminSession(token, at) {
  try {
    await chrome.storage.session.set({ [ADMIN_SESSION_KEY]: { token, at } });
  } catch {
    /* storage.session недоступен — остаёмся на памяти */
  }
}

async function issueAdminSession() {
  const token = safeUuid();
  const at = Date.now();
  adminSessionToken = token;
  adminSessionAt = at;
  await saveAdminSession(token, at);
  return token;
}

async function getValidAdminSession() {
  const s = await loadAdminSession();
  if (!s || !s.token) return null;
  if (Date.now() - s.at > ADMIN_SESSION_TTL) {
    await clearAdminSession();
    return null;
  }
  return s;
}

async function isAdminSessionValid(token) {
  if (!token) return false;
  const s = await getValidAdminSession();
  if (!s || token !== s.token) return false;
  adminSessionAt = Date.now(); // продлеваем активную сессию
  await saveAdminSession(s.token, adminSessionAt);
  return true;
}

async function clearAdminSession() {
  adminSessionToken = null;
  adminSessionAt = 0;
  try {
    await chrome.storage.session.remove(ADMIN_SESSION_KEY);
  } catch {
    /* storage.session недоступен — остаёмся на памяти */
  }
}

/** Разрешённые URL для ИИ-эндпоинтов: https для облака; для локальных — строго localhost/127.0.0.1/[::1]. */
function isAllowedAiUrl(raw, isLocal) {
  try {
    const u = new URL(String(raw || ''));
    if (isLocal) {
      const localHosts = ['localhost', '127.0.0.1', '[::1]'];
      return (
        (u.protocol === 'http:' || u.protocol === 'https:') &&
        localHosts.includes(u.hostname)
      );
    }
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Разрешённые URL для открытия в новой вкладке: только https. */
function isAllowedOpenUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

/* ==========================================================================
 * УСТАНОВКА
 * ========================================================================== */

/* Флаг «идёт генерация» в storage.local мог остаться true, если воркер
   уснул/перезапустился посреди запроса. При каждом пробуждении SW
   сбрасываем его, чтобы кнопка не зависла в состоянии «Генерирую…». */
async function resetStuckGenerationFlag() {
  try {
    const { prosGenActive } = await chrome.storage.local.get('prosGenActive');
    if (prosGenActive) await chrome.storage.local.set({ prosGenActive: false });
  } catch {
    /* storage недоступен — не критично */
  }
}
resetStuckGenerationFlag();
chrome.runtime.onStartup.addListener(resetStuckGenerationFlag);

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get([
    'prosSettings',
    'prosUsers',
    'prosReviews',
    'prosStats'
  ]);

  if (!stored.prosSettings) {
    await chrome.storage.local.set({ prosSettings: DEFAULT_SETTINGS });
  }
  if (!stored.prosStats) {
    await chrome.storage.local.set({
      prosStats: { generated: 0, reviews: 0, donations: 0 }
    });
  }
  if (!stored.prosUsers) await chrome.storage.local.set({ prosUsers: [] });
  if (!stored.prosReviews) await chrome.storage.local.set({ prosReviews: [] });
});

/* ==========================================================================
 * КЛИК ПО ИКОНКЕ
 * ========================================================================== */

/** Системные и служебные страницы, на которых браузер запрещает расширения. */
function isRestrictedUrl(url) {
  return /^(chrome|edge|about|chrome-extension|edge-extension|devtools|view-source):/i.test(
    String(url || '')
  );
}

/** Аккуратно сообщаем, что на системной странице расширение работать не может. */
async function notifyRestricted(tabId) {
  const lang = await detectLang();
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#f59e0b' });
    await chrome.action.setBadgeText({ tabId, text: '!' });
    await chrome.action.setTitle({
      tabId,
      title: T('restrictedTitle', lang)
    });
  } catch {
    /* на некоторых системных вкладках badge недоступен — не критично */
  }
  try {
    await chrome.notifications.create('pros-restricted', {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: T('notifyTitle', lang),
      message: T('restrictedMessage', lang),
      priority: 2
    });
  } catch (err) {
    console.warn('[Pros] Не удалось показать уведомление:', err.message);
  }
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id) return;
  if (isRestrictedUrl(tab.url)) {
    await notifyRestricted(tab.id);
    return;
  }

  const delivered = await sendToTab(tab.id, { type: 'PROS_TOGGLE' });
  if (delivered) return;

  // Вкладка открыта до установки/обновления расширения — внедряем на лету
  try {
    try {
      await chrome.scripting.insertCSS({
        target: { tabId: tab.id },
        files: ['styles.css']
      });
    } catch (cssErr) {
      console.warn('[Pros] Не удалось внедрить CSS:', cssErr.message);
    }
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: CONTENT_FILES
    });
    // init() в content.js асинхронный — даём виджету пару попыток открыться
    let opened = false;
    for (let i = 0; i < 6 && !opened; i++) {
      await new Promise((r) => setTimeout(r, 120));
      opened = await sendToTab(tab.id, { type: 'PROS_OPEN' });
    }
    if (!opened) {
      console.warn('[Pros] Виджет внедрён, но не ответил на открытие');
    }
  } catch (err) {
    console.warn('[Pros] Не удалось внедрить виджет:', err.message);
    // Например, Chrome Web Store или PDF-просмотрщик — тоже запрещённые страницы
    await notifyRestricted(tab.id);
  }
});

/* Сбрасываем badge «!», когда пользователь уходит на обычный сайт. */
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!changeInfo.url && changeInfo.status !== 'complete') return;
  const url = tab?.url || changeInfo.url || '';
  if (url && !isRestrictedUrl(url)) {
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    const lang = await detectLang();
    chrome.action.setTitle({ tabId, title: T('notifyTitle', lang) }).catch(() => {});
  }
});

function sendToTab(tabId, message) {
  return chrome.tabs
    .sendMessage(tabId, message)
    .then(() => true)
    .catch(() => false);
}

/* ==========================================================================
 * МАРШРУТИЗАЦИЯ СООБЩЕНИЙ
 * ========================================================================== */

/* Типы сообщений, доступные только администратору с активной сессией. */
const ADMIN_ONLY_TYPES = new Set([
  'PROS_ADMIN_DATA',
  'PROS_ADMIN_TOGGLE_DONATE',
  'PROS_ADMIN_DELETE_USER',
  'PROS_ADMIN_DELETE_REVIEW',
  'PROS_CHAT_THREADS',
  'PROS_CHAT_READ',
  'PROS_CHAT_REPLY',
  'PROS_CHAT_ALL'
]);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Принимаем сообщения только от собственного расширения
  if (!sender || sender.id !== chrome.runtime.id) return false;
  if (!msg || typeof msg !== 'object') {
    sendResponse({ ok: false, error: T('badMessage', 'ru') });
    return false;
  }
  const payload =
    msg.payload && typeof msg.payload === 'object' ? msg.payload : {};
  // Язык сообщений: из payload (добавляет js/api.js) или из storage.local
  const lang = pickLang(payload);
  // Текущий язык для функций слоя данных (localUpdate, cloudRequest),
  // которые не получают payload напрямую.
  currentLang = lang;

  (async () => {
    try {
      // Привилегированные команды — только при активной админ-сессии
      if (
        ADMIN_ONLY_TYPES.has(msg.type) &&
        !(await isAdminSessionValid(payload.adminToken))
      ) {
        sendResponse({ ok: false, error: T('adminRequired', lang) });
        return;
      }

      switch (msg.type) {
        /* --- ИИ --- */
        case 'PROS_GENERATE':
          sendResponse(await generateText(payload));
          break;
        case 'PROS_GENERATE_CANCEL':
          sendResponse(cancelGeneration(payload, lang));
          break;
        case 'PROS_GENERATE_IMAGE':
          sendResponse(await generateImage(payload));
          break;
        case 'PROS_REFINE':
          sendResponse(await refineText(payload));
          break;
        case 'PROS_PING':
          sendResponse(await pingProvider(lang));
          break;

        /* --- Уведомления --- */
        case 'PROS_NOTIFY':
          await showNotification(payload);
          sendResponse({ ok: true });
          break;
        case 'PROS_NOTIFY_CLEAR':
          chrome.notifications.clear('pros-ready');
          sendResponse({ ok: true });
          break;
        case 'PROS_OPEN_URL': {
          const url = String(msg.url || payload.url || '');
          if (!isAllowedOpenUrl(url)) {
            sendResponse({ ok: false, error: T('openUrlInvalid', lang) });
            break;
          }
          chrome.tabs.create({ url });
          sendResponse({ ok: true });
          break;
        }

        /* --- Слой данных --- */
        case 'PROS_AUTH':
          sendResponse(await authUser(payload));
          break;
        case 'PROS_SUBMIT_REVIEW':
          sendResponse(await submitReview(payload));
          break;
        case 'PROS_MARK_DONATED':
          sendResponse(await markDonated(payload));
          break;
        case 'PROS_DELETE_ACCOUNT':
          sendResponse(await deleteAccount(payload));
          break;

        /* --- Вебхук статистики (Google Таблица) --- */
        case 'PROS_WEBHOOK':
          sendResponse(await sendToWebhook(payload, lang));
          break;
        case 'PROS_CLIENT_ID':
          sendResponse({ ok: true, clientId: await getClientId() });
          break;
        case 'PROS_REVIEW_STATE':
          sendResponse({ ok: true, state: await getReviewState() });
          break;
        case 'PROS_REVIEW_STATE_SAVE': {
          const st = { ...payload };
          if (typeof st.comment === 'string') st.comment = st.comment.slice(0, 1000);
          sendResponse({
            ok: true,
            state: await setReviewState(st)
          });
          break;
        }

        /* --- Админ-сессия --- */
        case 'PROS_ADMIN_CHECK': {
          const token = payload.adminToken;
          if (token && (await isAdminSessionValid(token))) {
            sendResponse({ ok: true, adminToken: token });
            break;
          }
          if (!token) {
            // После F5 токен в памяти вкладки потерян — восстанавливаем
            // живую сессию из chrome.storage.session.
            const s = await getValidAdminSession();
            if (s) {
              adminSessionToken = s.token;
              adminSessionAt = Date.now();
              await saveAdminSession(s.token, adminSessionAt);
              sendResponse({ ok: true, adminToken: s.token });
              break;
            }
          }
          sendResponse({ ok: false });
          break;
        }
        case 'PROS_ADMIN_LOGOUT':
          await clearAdminSession();
          sendResponse({ ok: true });
          break;

        /* --- Чат поддержки --- */
        case 'PROS_CHAT_SEND':
          sendResponse(await chatSend(payload));
          break;
        case 'PROS_CHAT_THREAD':
          sendResponse(await chatThread(payload));
          break;
        case 'PROS_CHAT_THREADS':
          sendResponse(await adminChatThreads(lang));
          break;
        case 'PROS_CHAT_READ':
          sendResponse(await adminChatRead(payload));
          break;
        case 'PROS_CHAT_REPLY':
          sendResponse(await adminChatReply(payload));
          break;
        case 'PROS_CHAT_ALL':
          sendResponse(await adminChatAll(lang));
          break;
        case 'PROS_ADMIN_DATA':
          sendResponse(await adminGetData(lang));
          break;
        case 'PROS_ADMIN_TOGGLE_DONATE':
          sendResponse(await adminToggleDonate(payload));
          break;
        case 'PROS_ADMIN_DELETE_USER':
          sendResponse(await adminDeleteUser(payload));
          break;
        case 'PROS_ADMIN_DELETE_REVIEW':
          sendResponse(await adminDeleteReview(payload));
          break;
        default:
          sendResponse({ ok: false, error: T('unknownType', lang) });
      }
    } catch (err) {
      sendResponse({ ok: false, error: humanizeError(err, null, lang) });
    }
  })();
  // Все ветки выше асинхронные и вызывают sendResponse внутри IIFE,
  // поэтому канал ответа нужно держать открытым синхронно.
  return true;
});

/* ==========================================================================
 * ИИ: ПРОМПТЫ И ЗАПРОСЫ
 * ========================================================================== */

const PLATFORMS = {
  universal: 'частное объявление (пиши строго от первого лица «Я», без «мы предлагаем» и рекламного пафоса)',
  avito: 'объявление на Авито от частного лица (честный заголовок, факты, состояние без приукрашивания, условия самовывоза/доставки, без канцелярита и слоганов)',
  telegram: 'короткий пост в Telegram (цепляющая первая строка, 2–3 коротких абзаца по фактам, спокойный призыв написать в личку)',
  marketplace: 'карточку товара для Wildberries / Ozon (поисковые ключи в начале, польза и характеристики списком, без воды)',
  instagram: 'пост для соцсетей (живой разговорный язык, суть с первой строки, без штампов телемагазина)',
  linkedin: 'деловой B2B-пост (язык цифр, сроков и конкретной пользы для бизнеса без эмоций)'
};

const TONES = {
  expert: 'спокойный и уверенный, по делу',
  friendly: 'простой и дружелюбный, как в разговоре',
  bold: 'прямой и без обиняков',
  formal: 'сдержанный и официальный',
  funny: 'с лёгкой иронией, без клоунады'
};

/* Английские описания площадок и тона — для режима EN. */
const PLATFORMS_EN = {
  universal: 'a private classified ad (write strictly in first person "I", no "we offer" and no advertising pathos)',
  avito: 'a private seller ad for Avito (honest headline, facts, condition without embellishment, pickup/delivery terms, no bureaucratic language or slogans)',
  telegram: 'a short Telegram post (catching first line, 2–3 short paragraphs of facts, a calm call to DM)',
  marketplace: 'a product card for Wildberries / Ozon (search keywords first, benefits and specs as a list, no fluff)',
  instagram: 'a social media post (lively conversational language, the point in the first line, no TV-shop clichés)',
  linkedin: 'a business B2B post (language of numbers, timelines and concrete business benefit, no emotions)'
};

const TONES_EN = {
  expert: 'calm and confident, to the point',
  friendly: 'simple and friendly, like a conversation',
  bold: 'direct and straightforward',
  formal: 'restrained and formal',
  funny: 'lightly ironic, no clowning'
};

/**
 * Системный промпт генерации объявления.
 * lang: 'ru' (по умолчанию) или 'en' — язык готового текста объявления.
 */
function buildSystemPrompt(platform, tone, lang) {
  if (lang === 'en') {
    const p = PLATFORMS_EN[platform] || PLATFORMS_EN.universal;
    const t = TONES_EN[tone] || TONES_EN.expert;
    return [
      'You are an ordinary person selling their own item or service.',
      `Write text for ${p}. Tone of voice: ${t}.`,
      'Write in simple, lively, natural English based on facts.',
      'STRICTLY FORBIDDEN to write on behalf of a shop ("we offer", "our assortment", "hurry up and get", "limited edition", "an investment in...") and to use clichés ("unique", "high-quality", "buy now", "the perfect choice").',
      'Rely only on the data the user filled in, ignore empty fields and invent nothing.',
      'If a photo reference is attached — read the real details from it (color, condition, what is included) and weave them into the text without fantasy.',
      'No markdown. Return only the finished ad text.'
    ].join(' ');
  }
  const p = PLATFORMS[platform] || PLATFORMS.universal;
  const t = TONES[tone] || TONES.expert;
  return [
    'Ты — обычный человек, который продаёт свою вещь или предлагает услугу.',
    `Напиши текст для ${p}. Тон изложения: ${t}.`,
    'Пиши простым, живым русским языком по фактам.',
    'СТРОГО ЗАПРЕЩЕНО писать от лица магазина («мы предлагаем», «наш ассортимент», «успейте забрать», «ограниченная серия», «инвестиция в...») и использовать штампы («уникальный», «высококачественный», «спешите купить», «идеальный выбор»).',
    'Опирайся только на заполненные данные пользователя, пустые поля анкеты игнорируй и ничего не выдумывай.',
    'Если приложено фото-референс — считай с него реальные детали (цвет, состояние, комплектацию) и вплети в текст без фантазий.',
    'Без markdown-разметки. Верни только готовый текст объявления.'
  ].join(' ');
}

function resolveEndpoint(settings, lang) {
  const isLocal = settings.provider === 'local';
  const rawUrl = isLocal
    ? String(settings.localUrl || '').trim()
    : `${String(settings.cloudUrl || '').trim().replace(/\/+$/, '')}/chat/completions`;

  if (!isAllowedAiUrl(rawUrl, isLocal)) {
    throw new Error(
      isLocal ? T('urlLocalInvalid', lang) : T('urlApiInvalid', lang)
    );
  }
  const url = rawUrl;

  const headers = { 'Content-Type': 'application/json' };
  if (!isLocal && settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;

  return {
    url,
    headers,
    model: isLocal ? settings.localModel : settings.cloudModel,
    timeout: isLocal ? LOCAL_REQUEST_TIMEOUT : REQUEST_TIMEOUT
  };
}

/**
 * POST к OpenAI-совместимому эндпоинту.
 * @param {AbortSignal} [externalSignal] — сигнал от кнопки «Остановить».
 * @param {string} [lang] — язык сообщений об ошибках ('ru' | 'en').
 */
async function postChat(endpoint, messages, extra = {}, externalSignal, lang) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), endpoint.timeout || REQUEST_TIMEOUT);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  try {
    const res = await fetch(endpoint.url, {
      method: 'POST',
      headers: endpoint.headers,
      signal: controller.signal,
      body: JSON.stringify({
        model: endpoint.model,
        messages,
        temperature: DEFAULT_TEMPERATURE,
        stream: false,
        ...extra
      })
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${body.slice(0, 240)}`);
    }
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (!text) throw new Error(T('emptyModelResponse', lang));
    return text.trim();
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener?.('abort', onExternalAbort);
  }
}

/** Остановка активного запроса по requestId (кнопка «Остановить»). */
function cancelGeneration({ requestId }, lang) {
  const ctrl = activeRequests.get(requestId);
  if (ctrl) {
    ctrl.abort();
    activeRequests.delete(requestId);
    return { ok: true };
  }
  return { ok: false, error: T('requestAlreadyFinished', lang) };
}

/** Temperature: пользовательская настройка или живой дефолт 0.85. */
function resolveTemperature(settings) {
  const raw = settings?.temperature;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_TEMPERATURE;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 2 ? n : DEFAULT_TEMPERATURE;
}

/** Похоже ли это на «модель не поддерживает фото»? (HTTP 400/422 или ключевые слова) */
function isVisionUnsupportedError(err) {
  const m = String(err?.message || err);
  if (/HTTP (400|422)/.test(m)) return true;
  return /\b(image|vision|multimodal|support|content)\b/i.test(m);
}

async function generateText({ prompt, platform, tone, requestId, image, instructions, lang }) {
  let settings;
  try {
    const { prosSettings } = await chrome.storage.local.get('prosSettings');
    settings = { ...DEFAULT_SETTINGS, ...(prosSettings || {}) };

    const ctrl = new AbortController();
    if (requestId) activeRequests.set(requestId, ctrl);

    // Язык готового объявления: 'en' — английский, иначе русский
    const isEn = lang === 'en';
    const hasUserText = Boolean(String(prompt || '').trim());
    let userText =
      String(prompt || '').trim() ||
      (isEn
        ? 'Describe what is shown in the photo and write a selling ad.'
        : 'Опиши, что изображено на фото, и составь продающее объявление.');

    // Доп. условия, выбранные пользователем (чипы), как инструкции к запросу
    const cond = Array.isArray(instructions)
      ? instructions
          .map((s) => String(s || '').trim())
          .filter(Boolean)
          .slice(0, 12)
      : [];
    if (cond.length) {
      const header = isEn ? 'Additional conditions:\n- ' : 'Дополнительные условия:\n- ';
      userText += `\n\n${header}${cond.join('\n- ')}`;
    }
    const photo =
      typeof image === 'string' && /^data:image\/[a-z0-9.+-]+;base64,/i.test(image)
        ? image
        : '';
    const userContent = photo
      ? [
          { type: 'text', text: userText },
          { type: 'image_url', image_url: { url: photo } }
        ]
      : userText;

    try {
      const text = await postChat(
        resolveEndpoint(settings, isEn ? 'en' : 'ru'),
        [
          { role: 'system', content: buildSystemPrompt(platform, tone, isEn ? 'en' : 'ru') },
          { role: 'user', content: userContent }
        ],
        // Фиксированная температура для генерации: спокойный, предсказуемый текст
        { temperature: 0.4 },
        ctrl.signal,
        isEn ? 'en' : 'ru'
      );
      await bumpStats({ generated: 1 }); // счётчик для админ-панели
      return { ok: true, text };
    } catch (err) {
      // Умный фолбэк: модель не поддерживает фото — один повтор без фото,
      // только если у пользователя есть текстовый запрос. Никаких
      // параллельных или циклических повторов.
      if (photo && hasUserText && isVisionUnsupportedError(err)) {
        const text = await postChat(
          resolveEndpoint(settings, isEn ? 'en' : 'ru'),
          [
            { role: 'system', content: buildSystemPrompt(platform, tone, isEn ? 'en' : 'ru') },
            { role: 'user', content: userText }
          ],
          { temperature: 0.4 },
          ctrl.signal,
          isEn ? 'en' : 'ru'
        );
        await bumpStats({ generated: 1 });
        return { ok: true, text, visionFallback: true };
      }
      if (photo && !hasUserText && isVisionUnsupportedError(err)) {
        return {
          ok: false,
          error: T('visionUnsupported', isEn ? 'en' : 'ru')
        };
      }
      throw err;
    }
  } catch (err) {
    return { ok: false, error: humanizeError(err, settings, lang) };
  } finally {
    if (requestId) activeRequests.delete(requestId);
  }
}

/**
 * Быстрая доработка готового текста («Сделай короче», «+эмодзи» и т.д.).
 * Использует те же настройки ИИ, что и обычная генерация.
 * lang: 'en' — задание и готовый текст на английском, иначе русский.
 */
async function refineText({ text, instruction, requestId, lang }) {
  let settings;
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    const body = String(text || '').trim();
    const task = String(instruction || '').trim();
    if (!body) return { ok: false, error: T('noTextToRefine', l) };
    if (!task) return { ok: false, error: T('noRefineTask', l) };

    const { prosSettings } = await chrome.storage.local.get('prosSettings');
    settings = { ...DEFAULT_SETTINGS, ...(prosSettings || {}) };

    const ctrl = new AbortController();
    if (requestId) activeRequests.set(requestId, ctrl);

    const systemPrompt =
      l === 'en'
        ? 'You are an ad copy editor. Revise the text strictly according to the user task, ' +
          'keeping it lively and human without clichés or marketing hype. ' +
          'Return only the finished text.'
        : 'Ты — редактор объявлений. Исправь текст строго по заданию пользователя, ' +
          'сохранив живой человеческий язык без штампов и рекламного пафоса. ' +
          'Верни только готовый текст.';
    const userPrompt =
      l === 'en'
        ? `Task: ${task}\n\nAd text:\n${body}`
        : `Задание: ${task}\n\nТекст объявления:\n${body}`;

    const result = await postChat(
      resolveEndpoint(settings, l),
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt }
      ],
      { temperature: resolveTemperature(settings) },
      ctrl.signal,
      l
    );
    return { ok: true, text: result };
  } catch (err) {
    return { ok: false, error: humanizeError(err, settings, l) };
  } finally {
    if (requestId) activeRequests.delete(requestId);
  }
}

/** Ограничение числа диапазоном [min, max] с дефолтом при некорректном вводе. */
function clampNumber(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** URL картинки → data URL (fetch выполняется только здесь, в service worker). */
async function urlToDataUrl(url, signal, lang) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${T('imgDownloadFailed', lang)}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < buf.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, buf.subarray(i, i + CHUNK));
  }
  // content-type сервера не принимаем на веру: только image/*, иначе PNG
  const rawMime = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const mime = /^image\/[a-z0-9.+-]+$/i.test(rawMime) ? rawMime : 'image/png';
  return `data:${mime};base64,${btoa(bin)}`;
}

/**
 * Генерация изображений через OpenAI-совместимый API.
 * - Без исходного фото: /images/generations (Text-to-Image).
 * - С исходным фото: /images/edits — FormData (файл + prompt + model),
 *   для локального агента Automatic1111/Forge: /sdapi/v1/img2img.
 * Модель: prosSettings.imageModel, если пусто — явный дефолт gpt-image-1.
 * ВАЖНО: один прямой POST, никаких страховок, повторов и параллельных
 * запросов — при ошибке просто возвращаем её пользователю.
 */

/** data:image/...;base64,... → { blob, fileName, ext } */
function dataUrlToFormDataParts(dataUrl, lang) {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/i.exec(String(dataUrl));
  if (!m) throw new Error(T('imgBadSource', lang));
  const mime = String(m[1]).toLowerCase();
  const isB64 = Boolean(m[2]);
  const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';
  const bin = isB64 ? atob(m[3]) : decodeURIComponent(m[3]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return {
    blob: new Blob([bytes], { type: mime }),
    fileName: `image.${ext}`,
    ext
  };
}

/** Ответ img2img → массив data-URL (b64_json, url или массив base64-строк). */
function parseImageResponse(data) {
  const items = Array.isArray(data?.data) ? data.data : [];
  const images = [];
  for (const it of items) {
    if (it?.b64_json) images.push(`data:image/png;base64,${it.b64_json}`);
    else if (typeof it === 'string' && /^[A-Za-z0-9+/=\s]+$/.test(it.slice(0, 64)))
      images.push(`data:image/png;base64,${it}`);
  }
  return images;
}

/** Корень локального генератора фото (Automatic1111 / Forge), либо '' если не задан. */
function resolveLocalImageRoot(settings) {
  let raw = String(settings.localImageUrl || '').trim();
  if (!raw) {
    const main = String(settings.localUrl || '').trim();
    if (/sdapi|automatic|forge|:7860/i.test(main)) raw = main;
  }
  if (!raw) return '';
  return raw
    .replace(/\/+$/, '')
    .replace(/\/sdapi(\/v1)?.*$/i, '')
    .replace(/\/v1(\/chat\/completions)?.*$/i, '')
    .replace(/\/+$/, '');
}

/** Ответ Automatic1111 / Forge ({ images: [base64...] }) → массив data-URL. */
function parseA1111Images(data) {
  const list = Array.isArray(data?.images) ? data.images : [];
  const images = [];
  for (const it of list) {
    if (typeof it !== 'string' || !it) continue;
    images.push(/^data:image\//i.test(it) ? it : `data:image/png;base64,${it}`);
  }
  return images;
}

async function generateImage({ prompt, width, height, count, image, strength, requestId, lang }) {
  let settings;
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    const { prosSettings } = await chrome.storage.local.get('prosSettings');
    settings = { ...DEFAULT_SETTINGS, ...(prosSettings || {}) };

    const text = String(prompt || '').trim();
    if (!text) return { ok: false, error: T('imgEmptyPrompt', l) };

    const w = Math.round(Number(width));
    const h = Math.round(Number(height));
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 64 || h < 64 || w > 4096 || h > 4096) {
      return { ok: false, error: T('imgBadSize', l) };
    }
    // Количество ограничено диапазоном 1–4
    const n = Math.min(4, Math.max(1, Math.round(Number(count)) || 1));

    // Исходное фото для img2img (data:image/...;base64,...) и сила изменений 0.15–0.75
    const srcPhoto =
      typeof image === 'string' && /^data:image\/[a-z0-9.+-]+;base64,/i.test(image)
        ? image
        : '';
    const str = clampNumber(Number(strength), 0.15, 0.75, 0.35);

    // Модель для фото: поле «Модель для фото», иначе явный дефолт.
    // Текстовую модель НЕ подставляем — она не умеет генерировать картинки.
    const model = String(settings.imageModel || '').trim() || DEFAULT_IMAGE_MODEL;

    const isLocal = settings.provider === 'local';
    const ctrl = new AbortController();
    if (requestId) activeRequests.set(requestId, ctrl);
    const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT);

    const localRoot = isLocal ? resolveLocalImageRoot(settings) : '';

    try {
      /* ---------- Локальный генератор фото: Automatic1111 / Forge ---------- */
      if (isLocal) {
        // Текстовая Ollama/LM Studio фото не рисует — в облако не падаем
        if (!localRoot) {
          return { ok: false, error: T('imgLocalTextOnly', l) };
        }
        const url = `${localRoot}/sdapi/v1/${srcPhoto ? 'img2img' : 'txt2img'}`;
        if (!isAllowedAiUrl(url, true)) {
          return {
            ok: false,
            error: T(srcPhoto ? 'urlLocalImg2ImgInvalid' : 'urlLocalImgInvalid', l)
          };
        }
        const body = {
          prompt: text,
          width: w,
          height: h,
          batch_size: n
        };
        if (srcPhoto) {
          body.init_images = [srcPhoto.replace(/^data:[^;]+;base64,/, '')];
          body.denoising_strength = str;
        }
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify(body)
        });
        if (!res.ok) {
          const errBody = await res.text().catch(() => '');
          throw new Error(`HTTP ${res.status}: ${errBody.slice(0, 240)}`);
        }
        const data = await res.json();
        let images = parseA1111Images(data);
        if (!images.length) images = parseImageResponse(data);
        if (!images.length) throw new Error(T('localEmptyResponse', l));
        await bumpStats({ generated: images.length });
        return { ok: true, images, mode: srcPhoto ? 'img2img' : 'text2img' };
      }

      /* ---------- Img2Img: исходное фото прикреплено ---------- */
      if (srcPhoto) {
        // OpenAI-совместимый API: FormData на /images/edits
        const base = String(settings.cloudUrl || '').trim().replace(/\/+$/, '');
        let url = base;
        if (/\/chat\/completions$/i.test(base)) {
          url = base.replace(/\/chat\/completions$/i, '/images/edits');
        } else {
          url = `${base}/images/edits`;
        }
        if (!isAllowedAiUrl(url, false)) {
          return { ok: false, error: T('urlApiImagesEditInvalid', l) };
        }
        const { blob, fileName } = dataUrlToFormDataParts(srcPhoto, l);
        const form = new FormData();
        form.append('image', blob, fileName);
        form.append('prompt', text);
        form.append('model', model);
        form.append('size', `${w}x${h}`);
        form.append('n', String(n));
        form.append('response_format', 'b64_json');
        // Сила изменений: gpt-image-* поддерживает параметр strength
        if (/gpt-image/i.test(model)) form.append('strength', String(str));

        const headers = {};
        if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;
        // Content-Type не задаём вручную — браузер сам поставит boundary
        const res = await fetch(url, {
          method: 'POST',
          headers,
          signal: ctrl.signal,
          body: form
        });
        if (!res.ok) {
          const body = await res.text().catch(() => '');
          throw new Error(`HTTP ${res.status}: ${body.slice(0, 240)}`);
        }
        const data = await res.json();
        const images = parseImageResponse(data);
        if (!images.length) throw new Error(T('emptyModelResponse', l));
        await bumpStats({ generated: 1 });
        return { ok: true, images, mode: 'img2img' };
      }

      /* ---------- Text-to-Image: исходного фото нет ---------- */
      const base = String(settings.cloudUrl || '').trim().replace(/\/+$/, '');
      let url = base;
      if (/\/chat\/completions$/i.test(base)) {
        url = base.replace(/\/chat\/completions$/i, '/images/generations');
      } else {
        url = `${base}/images/generations`;
      }
      if (!isAllowedAiUrl(url, false)) {
        return { ok: false, error: T('urlApiImagesInvalid', l) };
      }

      const headers = { 'Content-Type': 'application/json' };
      if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;
      // РОВНО ОДИН запрос: без повторов, страховок и параллельных вызовов
      const res = await fetch(url, {
        method: 'POST',
        headers,
        signal: ctrl.signal,
        body: JSON.stringify({
          model,
          prompt: text,
          size: `${w}x${h}`,
          n,
          response_format: 'b64_json'
        })
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${body.slice(0, 240)}`);
      }
      const data = await res.json();
      const items = Array.isArray(data?.data) ? data.data : [];
      const images = [];
      for (const it of items) {
        // Поддержка обоих форматов ответа: b64_json и прямой url
        if (it?.b64_json) images.push(`data:image/png;base64,${it.b64_json}`);
        else if (it?.url) images.push(await urlToDataUrl(it.url, ctrl.signal, l));
      }
      if (!images.length) throw new Error(T('emptyModelResponse', l));
      await bumpStats({ generated: 1 });
      return { ok: true, images, mode: 'text2img' };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return { ok: false, error: humanizeError(err, settings, l) };
  } finally {
    if (requestId) activeRequests.delete(requestId);
  }
}

async function pingProvider(lang) {
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    const { prosSettings } = await chrome.storage.local.get('prosSettings');
    const settings = { ...DEFAULT_SETTINGS, ...(prosSettings || {}) };
    await postChat(
      resolveEndpoint(settings, l),
      [
        {
          role: 'user',
          content: l === 'en' ? 'Reply with one word: ok' : 'Ответь одним словом: ok'
        }
      ],
      { max_tokens: 8, temperature: 0 },
      null,
      l
    );
    return { ok: true, message: T('pingOk', l) };
  } catch (err) {
    return { ok: false, message: humanizeError(err, null, l) };
  }
}

/**
 * Перевод технических ошибок API на понятный язык интерфейса.
 * @param {Error} err
 * @param {object|null} settings — настройки ИИ (чтобы подсказать про локальный сервер).
 * @param {string} [lang] — 'ru' | 'en'.
 */
function humanizeError(err, settings, lang) {
  const l = lang === 'en' ? 'en' : 'ru';
  if (err?.name === 'AbortError') {
    const wait = settings?.provider === 'local' ? T('waitLocal', l) : T('waitCloud', l);
    return T('abortTimeout', l).replace('{wait}', wait);
  }
  const m = String(err?.message || err);

  // HTTP-ошибки OpenAI-совместимых API
  const http = m.match(/HTTP (\d{3})/);
  if (http) {
    const code = http[1];
    if (code === '401') return T('err401', l);
    if (code === '403') return T('err403', l);
    if (code === '429') return T('err429', l);
    if (code === '404') return T('err404', l);
    if (code === '400') return T('err400', l);
    if (code >= 500) return T('err5xx', l).replace('{code}', code);
    return T('errOther', l).replace('{code}', code);
  }

  // Сетевые ошибки
  if (m.includes('Failed to fetch') || m.includes('NetworkError') || m.includes('load failed')) {
    if (settings?.provider === 'local') return T('localServerDown', l);
    return T('apiUnreachable', l);
  }

  return m;
}

/* ==========================================================================
 * УВЕДОМЛЕНИЯ
 * ========================================================================== */

async function showNotification({ title, message, lang }) {
  const l = lang || (await detectLang());
  await chrome.notifications.create('pros-ready', {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: title || T('notifyTitle', l),
    message: message || T('notifyReady', l),
    priority: 2
  });
}

chrome.notifications.onClicked.addListener(async (notificationId) => {
  if (notificationId === 'pros-restricted') {
    chrome.notifications.clear('pros-restricted');
    return;
  }
  chrome.notifications.clear('pros-ready');
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) await sendToTab(tab.id, { type: 'PROS_OPEN' });
});

/* ==========================================================================
 * СЛОЙ ДАННЫХ
 * ----------------------------------------------------------------------------
 * Единая точка доступа к данным. Сейчас — chrome.storage.local.
 * Если в config.js заполнены backend.url и backend.anonKey (или
 * backend.enabled = true) — те же операции уходят в облако по REST.
 *
 * Контракт для своего бэкенда (provider: 'custom'):
 *   GET    {url}{endpoint}          -> массив записей
 *   POST   {url}{endpoint}          -> создание, тело = запись
 *   PATCH  {url}{endpoint}?id=...   -> обновление
 *   DELETE {url}{endpoint}?id=...   -> удаление
 * Заголовки: Authorization: Bearer <anonKey>, apikey: <anonKey>
 * ========================================================================== */

const store = {
  /** Читаем список. query — доп. PostgREST-фильтр (например 'userId=eq.USR-1&order=createdAt.asc'). */
  async list(table, query) {
    if (!cloudEnabled()) return localList(table, query);
    const data = await cloudRequest(table, { method: 'GET', query });
    // stats в Supabase — таблица key/value; приводим к объекту { generated, ... }
    if (table === 'stats') return normalizeStats(data);
    return data;
  },
  /** Добавляем запись. */
  async insert(table, record) {
    if (!cloudEnabled()) return localInsert(table, record);
    return cloudRequest(table, { method: 'POST', body: record });
  },
  /** Обновляем запись по id. */
  async update(table, id, patch) {
    if (!cloudEnabled()) return localUpdate(table, id, patch);
    return cloudRequest(table, { method: 'PATCH', id, body: patch });
  },
  /** Удаляем запись по id. */
  async remove(table, id) {
    if (!cloudEnabled()) return localRemove(table, id);
    return cloudRequest(table, { method: 'DELETE', id });
  }
};

function cloudEnabled() {
  const b = CFG.backend || {};
  return Boolean(b.enabled && b.url && (b.anonKey || b.provider === 'custom'));
}

function tableName(table) {
  return CFG.backend?.tables?.[table] || table;
}

/* ---------- Локальная реализация ---------- */

const LOCAL_KEYS = {
  users: 'prosUsers',
  reviews: 'prosReviews',
  stats: 'prosStats',
  messages: 'prosMessages'
};

async function localList(table, query) {
  const key = LOCAL_KEYS[table];
  if (table === 'stats') {
    const { [key]: stats } = await chrome.storage.local.get(key);
    return stats || { generated: 0, reviews: 0, donations: 0 };
  }
  const { [key]: rows } = await chrome.storage.local.get(key);
  let list = Array.isArray(rows) ? rows : [];
  // Простой локальный эквивалент PostgREST-фильтра userId=eq.<id>
  const m = /(?:^|&)userId=eq\.([^&]+)/.exec(String(query || ''));
  if (m) {
    const uid = decodeURIComponent(m[1]);
    list = list.filter((r) => r.userId === uid);
  }
  return list;
}

async function localInsert(table, record) {
  const key = LOCAL_KEYS[table];
  const rows = await localList(table);
  rows.push(record);
  await chrome.storage.local.set({ [key]: rows });
  return record;
}

async function localUpdate(table, id, patch) {
  const key = LOCAL_KEYS[table];
  const rows = await localList(table);
  const idx = rows.findIndex((r) => r.userId === id || r.id === id);
  if (idx === -1) throw new Error(T('recordNotFound', currentLang));
  rows[idx] = { ...rows[idx], ...patch };
  await chrome.storage.local.set({ [key]: rows });
  return rows[idx];
}

async function localRemove(table, id) {
  const key = LOCAL_KEYS[table];
  const rows = await localList(table);
  const next = rows.filter((r) => r.userId !== id && r.id !== id);
  await chrome.storage.local.set({ [key]: next });
  return { ok: true };
}

/* ---------- Облачная реализация (REST) ---------- */

async function cloudRequest(table, { method, body, id, query, prefer }) {
  const b = CFG.backend;
  const base = String(b.url || '').replace(/\/+$/, '');
  let url;

  if (b.provider === 'firebase') {
    // Firebase Realtime REST: /table.json
    url = `${base}/${tableName(table)}.json`;
    if (id) url += `/${encodeURIComponent(id)}.json`;
    if (b.anonKey) url += `${url.includes('?') ? '&' : '?'}auth=${b.anonKey}`;
  } else if (b.provider === 'custom') {
    const ep = b.customEndpoints?.[table] || `/${table}`;
    url = `${base}${ep}`;
    if (id) url += `?id=${encodeURIComponent(id)}`;
  } else {
    // Supabase: REST PostgREST. /rest/v1 добавляем один раз — если он уже
    // указан в url, не дублируем путь.
    const sbBase = base.replace(/\/rest\/v1$/i, '');
    url = `${sbBase}/rest/v1/${tableName(table)}`;
    const params = [];
    if (id) {
      // В users первичный ключ — userId, в reviews/messages — id.
      const idCol = table === 'users' ? 'userId' : 'id';
      params.push(`${idCol}=eq.${encodeURIComponent(id)}`);
    }
    if (query) params.push(String(query).replace(/^\?/, ''));
    if (params.length) url += `?${params.join('&')}`;
  }

  const headers = { Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  if (b.provider === 'supabase') {
    headers.apikey = b.anonKey;
    headers.Authorization = `Bearer ${b.anonKey}`;
    const prefers = [];
    if (method === 'POST' || method === 'PATCH') prefers.push('return=representation');
    if (prefer) prefers.push(prefer);
    if (prefers.length) headers.Prefer = prefers.join(',');
  } else if (b.anonKey && b.provider === 'custom') {
    headers.Authorization = `Bearer ${b.anonKey}`;
  }

  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(
      T('dbHttpError', currentLang)
        .replace('{status}', res.status)
        .replace('{text}', text.slice(0, 200))
    );
  }
  const data = await res.json().catch(() => null);
  if ((method === 'POST' || method === 'PATCH') && Array.isArray(data)) return data[0];
  return data;
}

/**
 * PostgREST-фильтр для таблицы messages (только Supabase).
 * Локально/для custom/firebase возвращает undefined — фильтрация идёт в коде.
 */
function messagesQuery(extra) {
  if (!cloudEnabled() || CFG.backend?.provider !== 'supabase') return undefined;
  return [extra, 'order=createdAt.asc', 'limit=1000'].filter(Boolean).join('&');
}

/** Привести ответ таблицы stats (key/value) к объекту счётчиков. */
function normalizeStats(data) {
  const empty = { generated: 0, reviews: 0, donations: 0 };
  if (!data) return empty;
  if (!Array.isArray(data)) return data;
  if (!data.length) return empty;
  // Вариант 1: строки { key, value }
  if (data[0] && typeof data[0] === 'object' && 'key' in data[0]) {
    const out = { ...empty };
    for (const row of data) {
      if (row && row.key) out[row.key] = Number(row.value) || 0;
    }
    return out;
  }
  // Вариант 2: одна строка с колонками generated/reviews/donations
  return { ...empty, ...data[0] };
}

/**
 * Удаление всех записей пользователя из таблицы.
 * Supabase — один DELETE-запрос по фильтру userId=eq.<id> (PostgREST,
 * заголовки apikey/Authorization добавляет cloudRequest).
 * local/firebase/custom — фолбэк: читаем список и удаляем поштучно.
 */
async function removeUserRows(table, userId) {
  if (!userId) return { ok: true };
  if (cloudEnabled() && CFG.backend?.provider === 'supabase') {
    return cloudRequest(table, {
      method: 'DELETE',
      query: `userId=eq.${encodeURIComponent(userId)}`
    });
  }
  const rows = await store.list(table);
  const list = Array.isArray(rows) ? rows : [];
  for (const r of list.filter((r) => r.userId === userId)) {
    await store.remove(table, r.id);
  }
  return { ok: true };
}

/* ---------- Счётчики статистики ---------- */

async function bumpStats(delta) {
  const stats = await store.list('stats');
  const next = { ...stats };
  for (const [k, v] of Object.entries(delta)) {
    next[k] = (Number(next[k]) || 0) + v;
    if (k === 'donations') next[k] = Math.max(0, next[k]);
  }
  if (cloudEnabled()) {
    if (CFG.backend?.provider === 'supabase') {
      // Таблица stats — key/value: upsert по ключу key
      const rows = Object.entries(next).map(([key, value]) => ({ key, value }));
      await cloudRequest('stats', {
        method: 'POST',
        body: rows,
        query: 'on_conflict=key',
        prefer: 'resolution=merge-duplicates'
      });
    } else {
      await cloudRequest('stats', { method: 'POST', body: next });
    }
  } else {
    await chrome.storage.local.set({ prosStats: next });
  }
  return next;
}

/* ==========================================================================
 * БИЗНЕС-ОПЕРАЦИИ
 * ========================================================================== */

/** Генерация User ID вида USR-849201 (уникальный, с проверкой коллизий). */
async function makeUserId() {
  const users = await store.list('users');
  const taken = new Set(users.map((u) => u.userId));
  let id;
  do {
    id = `USR-${safeUuid().replace(/-/g, '').slice(0, 8).toUpperCase()}`;
  } while (taken.has(id));
  return id;
}

/**
 * Вход: обычный пользователь (имя/ник) или администратор (пароль из config.js).
 */
async function authUser({ name, email, role, adminPassword, lang }) {
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    if (role === 'admin') {
      const now = Date.now();
      if (now < adminLockedUntil) {
        const wait = Math.ceil((adminLockedUntil - now) / 1000);
        return {
          ok: false,
          error: T('adminTooManyAttempts', l).replace('{wait}', wait)
        };
      }
      let okPass = Boolean(CFG.admin?.allowPasswordless);
      if (!okPass) {
        try {
          okPass = await verifyAdminPassword(adminPassword);
        } catch {
          okPass = false;
        }
      }
      if (!okPass) {
        adminFailedAttempts++;
        if (adminFailedAttempts >= ADMIN_MAX_ATTEMPTS) {
          adminLockedUntil = Date.now() + ADMIN_LOCK_MS;
          adminFailedAttempts = 0;
          return {
            ok: false,
            error: T('adminTooManyAttempts30', l)
          };
        }
        return { ok: false, error: T('adminWrongPassword', l) };
      }
      adminFailedAttempts = 0;
      adminLockedUntil = 0;
      const adminToken = await issueAdminSession();
      return {
        ok: true,
        user: { userId: 'ADMIN', name: T('adminName', l), role: 'admin' },
        adminToken
      };
    }

    const cleanName = String(name || '').trim();
    const cleanEmail = String(email || '').trim();
    if (cleanName.length < 2) return { ok: false, error: T('nameTooShort', l) };
    if (cleanName.length > 40) return { ok: false, error: T('nameTooLong', l) };
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return { ok: false, error: T('badEmail', l) };
    }

    // Если пользователь с таким именем уже есть — входим под ним.
    // ВАЖНО: роль из хранилища не принимается на веру — обычный вход
    // всегда даёт роль 'user'; админ получает права только по паролю.
    const users = await store.list('users');
    const existing = users.find(
      (u) => u.name.toLowerCase() === cleanName.toLowerCase()
    );
    if (existing) {
      const patch = {};
      if (cleanEmail && cleanEmail !== existing.email) patch.email = cleanEmail;
      const user = Object.keys(patch).length
        ? await store.update('users', existing.userId, patch)
        : existing;
      return { ok: true, user: { ...user, role: 'user' } };
    }

    const user = {
      userId: await makeUserId(),
      name: cleanName,
      email: cleanEmail,
      role: 'user',
      hasDonated: false,
      reviews: 0,
      generations: 0,
      createdAt: new Date().toISOString()
    };
    await store.insert('users', user);
    return { ok: true, user };
  } catch (err) {
    return { ok: false, error: humanizeError(err, null, l) };
  }
}

/** Отправка отзыва: оценка + текст, User ID и имя прикрепляются автоматически. */
async function submitReview({ userId, userName, rating, text, lang }) {
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    const body = String(text || '').trim().slice(0, 1000);
    const value = Number(rating);
    if (!userId || userId === 'ADMIN') return { ok: false, error: T('loginFirst', l) };
    if (!(value >= 1 && value <= 5)) return { ok: false, error: T('ratingRange', l) };
    if (body.length < 3) return { ok: false, error: T('reviewTooShort', l) };

    const review = {
      id: `rv-${safeUuid()}`,
      userId,
      userName,
      rating: value,
      text: body,
      createdAt: new Date().toISOString()
    };
    await store.insert('reviews', review);
    await store.update('users', userId, { reviews: (await userReviews(userId)) + 1 });
    await bumpStats({ reviews: 1 });

    /* Защита от повторной отправки: сохраняем состояние отзыва. */
    await setReviewState({
      rating: value,
      comment: body.slice(0, 1000),
      submittedAt: review.createdAt
    });
    /* Событие в Google Таблицу (сбой вебхука не отменяет успех отзыва). */
    const hook = await sendToWebhook(
      {
        event: 'review',
        rating: value,
        comment: body.slice(0, 1000)
      },
      l
    );

    return { ok: true, review, webhook: hook };
  } catch (err) {
    return { ok: false, error: humanizeError(err, null, l) };
  }
}

async function userReviews(userId) {
  const reviews = await store.list(
    'reviews',
    `userId=eq.${encodeURIComponent(userId)}`
  );
  return (Array.isArray(reviews) ? reviews : []).filter((r) => r.userId === userId).length;
}

/** Кнопка «Я поддержал автора» — ставит hasDonated: true. */
async function markDonated({ userId, amount, lang }) {
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    if (!userId || userId === 'ADMIN') return { ok: false, error: T('loginFirst', l) };
    await store.update('users', userId, {
      hasDonated: true,
      donatedAt: new Date().toISOString()
    });
    await bumpStats({ donations: 1 });
    /* Событие доната в Google Таблицу (сумма — выбранная или 0). */
    const hook = await sendToWebhook(
      {
        event: 'donate',
        amount: Number(amount) || 0,
        userId: await getClientId()
      },
      l
    );
    return { ok: true, webhook: hook };
  } catch (err) {
    return { ok: false, error: humanizeError(err, null, l) };
  }
}

/* ==========================================================================
 * ЧАТ ПОДДЕРЖКИ (пользователь ↔ админ)
 * ----------------------------------------------------------------------------
 * Хранится так же, как остальные данные: локально или в облачной БД.
 * Формат сообщения:
 *   { id, userId, userName, text, from: 'user' | 'admin', createdAt, read }
 * Тред = все сообщения одного userId, отсортированные по времени.
 * ========================================================================== */

function chatId() {
  return `m-${safeUuid()}`;
}

/** Пользователь отправляет сообщение админу. */
async function chatSend({ userId, userName, text, lang }) {
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    const body = String(text || '').trim();
    if (!userId || userId === 'ADMIN') return { ok: false, error: T('loginFirst', l) };
    if (body.length < 1) return { ok: false, error: T('emptyMessage', l) };
    if (body.length > 2000) return { ok: false, error: T('messageTooLong', l) };

    const msg = {
      id: chatId(),
      userId,
      userName: String(userName || '').slice(0, 40),
      text: body,
      from: 'user',
      createdAt: new Date().toISOString(),
      read: false
    };
    await store.insert('messages', msg);
    return { ok: true, message: msg };
  } catch (err) {
    return { ok: false, error: humanizeError(err, null, l) };
  }
}

/** Тред пользователя (для чата пользователя). Отмечает ответы админа прочитанными. */
async function chatThread({ userId, lang }) {
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    if (!userId) return { ok: false, error: T('loginFirst', l) };
    const all = await store.list(
      'messages',
      messagesQuery(`userId=eq.${encodeURIComponent(userId)}`)
    );
    const list = (Array.isArray(all) ? all : [])
      .filter((m) => m.userId === userId)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

    // Ответы админа считаем прочитанными, как только пользователь открыл тред
    const unreadAdminReplies = list.filter((m) => m.from === 'admin' && !m.read);
    if (unreadAdminReplies.length) {
      for (const m of unreadAdminReplies) {
        await store.update('messages', m.id, { read: true });
        m.read = true;
      }
    }
    return { ok: true, messages: list };
  } catch (err) {
    return { ok: false, error: humanizeError(err, null, l) };
  }
}

/** Список тредов для админ-панели: один объект на пользователя. */
async function adminChatThreads(lang) {
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    const all = await store.list('messages', messagesQuery());
    const list = Array.isArray(all) ? all : [];
    const threads = new Map();

    for (const m of list) {
      if (!threads.has(m.userId)) {
        threads.set(m.userId, {
          userId: m.userId,
          userName: m.userName || m.userId,
          lastText: '',
          lastAt: '',
          unread: 0, // сообщения от пользователя без ответа админа
          messages: []
        });
      }
      const t = threads.get(m.userId);
      t.messages.push(m);
      if (!t.lastAt || String(m.createdAt) > t.lastAt) {
        t.lastAt = m.createdAt;
        t.lastText = m.text;
        t.userName = m.userName || t.userName;
      }
      if (m.from === 'user' && !m.read) t.unread++;
    }

    // Отсортируем: сначала с непрочитанными, затем по свежести сообщения
    const arr = [...threads.values()].sort((a, b) => {
      if (b.unread !== a.unread) return b.unread - a.unread;
      return String(b.lastAt).localeCompare(String(a.lastAt));
    });
    return { ok: true, threads: arr };
  } catch (err) {
    return { ok: false, error: humanizeError(err, null, l) };
  }
}

/** Полный тред + ответ админа. */
async function adminChatReply({ userId, text, lang }) {
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    if (!userId) return { ok: false, error: T('noRecipient', l) };
    const body = String(text || '').trim();
    if (!body) return { ok: false, error: T('emptyMessage', l) };
    if (body.length > 2000) return { ok: false, error: T('messageTooLong', l) };

    const msg = {
      id: chatId(),
      userId,
      userName: T('adminName', l),
      text: body,
      from: 'admin',
      createdAt: new Date().toISOString(),
      read: false
    };
    await store.insert('messages', msg);

    // Админ открыл/ответил в диалоге — все сообщения пользователя
    // считаются прочитанными (счётчик непрочитанного обнуляется)
    await adminChatRead({ userId });

    const all = await store.list(
      'messages',
      messagesQuery(`userId=eq.${encodeURIComponent(userId)}`)
    );
    const thread = (Array.isArray(all) ? all : [])
      .filter((m) => m.userId === userId)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

    return { ok: true, message: msg, thread };
  } catch (err) {
    return { ok: false, error: humanizeError(err, null, l) };
  }
}

/**
 * Принудительная отметка всех сообщений пользователя прочитанными.
 * Вызывается, когда админ открывает диалог или отправляет в него ответ.
 * Хранится в chrome.storage.local (поле read) / облачной БД.
 */
async function adminChatRead({ userId, lang }) {
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    if (!userId) return { ok: false, error: T('noUser', l) };
    const all = await store.list(
      'messages',
      messagesQuery(`userId=eq.${encodeURIComponent(userId)}`)
    );
    const unread = (Array.isArray(all) ? all : []).filter(
      (m) => m.userId === userId && !m.read
    );
    for (const m of unread) {
      await store.update('messages', m.id, { read: true });
    }
    return { ok: true, marked: unread.length };
  } catch (err) {
    return { ok: false, error: humanizeError(err, null, l) };
  }
}

/**
 * Вся история чатов, сгруппированная по пользователям.
 * Нужна админ-панели для экспорта «Скачать историю чатов» (.txt на диск ПК).
 */
async function adminChatAll(lang) {
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    const all = await store.list('messages', messagesQuery());
    const list = Array.isArray(all) ? all : [];
    const groups = new Map();

    for (const m of list) {
      if (!groups.has(m.userId)) {
        groups.set(m.userId, {
          userId: m.userId,
          userName: m.userName || m.userId,
          messages: []
        });
      }
      const g = groups.get(m.userId);
      g.messages.push(m);
      // Имя пользователя не должно затираться именем «Администратор»
      if (m.from === 'user') g.userName = m.userName || g.userId;
    }

    for (const g of groups.values()) {
      g.messages.sort((a, b) =>
        String(a.createdAt).localeCompare(String(b.createdAt))
      );
    }
    return { ok: true, groups: [...groups.values()] };
  } catch (err) {
    return { ok: false, error: humanizeError(err, null, l) };
  }
}

/** Удаление собственной учётной записи (из профиля пользователя). */
async function deleteAccount({ userId, lang }) {
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    if (!userId || userId === 'ADMIN') {
      return { ok: false, error: T('adminAccountProtected', l) };
    }
    const users = await store.list('users');
    const exists = users.some((u) => u.userId === userId);
    if (!exists) return { ok: true };

    // Удаляем отзывы и переписку пользователя (в Supabase — одним DELETE на таблицу)
    await Promise.all([
      removeUserRows('reviews', userId),
      removeUserRows('messages', userId)
    ]);
    await store.remove('users', userId);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: humanizeError(err, null, l) };
  }
}

/* ---------- Админ-операции ---------- */

async function adminGetData(lang) {
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    const [users, reviews, stats] = await Promise.all([
      store.list('users'),
      store.list('reviews'),
      store.list('stats')
    ]);
    return {
      ok: true,
      users: Array.isArray(users) ? users : [],
      reviews: Array.isArray(reviews) ? reviews : [],
      stats: stats || { generated: 0, reviews: 0, donations: 0 },
      cloud: cloudEnabled()
    };
  } catch (err) {
    return { ok: false, error: humanizeError(err, null, l) };
  }
}

async function adminToggleDonate({ userId, value, lang }) {
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    const updated = await store.update('users', userId, {
      hasDonated: Boolean(value),
      donatedAt: value ? new Date().toISOString() : null
    });
    await bumpStats({ donations: value ? 1 : -1 });
    return { ok: true, user: updated };
  } catch (err) {
    return { ok: false, error: humanizeError(err, null, l) };
  }
}

async function adminDeleteUser({ userId, lang }) {
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    await Promise.all([
      removeUserRows('reviews', userId),
      removeUserRows('messages', userId)
    ]);
    await store.remove('users', userId);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: humanizeError(err, null, l) };
  }
}

async function adminDeleteReview({ id, lang }) {
  const l = lang === 'en' ? 'en' : 'ru';
  try {
    await store.remove('reviews', id);
    await bumpStats({ reviews: -1 });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: humanizeError(err, null, l) };
  }
}