/* =========================================================================
 * Pros — гениально просто!  ·  content.js
 *
 * Создаёт НЕЗАВИСИМЫЙ виджет поверх страницы:
 *   host-элемент -> Shadow DOM -> <style> + разметка панели.
 * Shadow DOM гарантирует изоляцию стилей от сайта.
 *
 * Экраны: Вход -> Главный / Настройки / Отзывы / Админ-панель.
 * Возможности: drag&drop, resize, сворачивание в капсулу, темы,
 * генерация текста, копирование, отзывы, донат, админка.
 * ========================================================================= */

(() => {
  'use strict';

  if (window.top !== window) return; // не внедряемся во iframe

  const HOST_ID = 'pros-widget-host';
  if (document.getElementById(HOST_ID)) return; // защита от повторного внедрения

  /* =======================================================================
   * КОНФИГ (из config.js, подключённого рядом в манифесте)
   * ===================================================================== */
  const CFG =
    window.PROS_CONFIG ||
    {
      links: {},
      docs: {},
      admin: { allowPasswordless: false }
    };

  const MIN_W = 360;
  const MIN_H = 320;

  /* ---------- i18n (js/i18n.js, с безопасным фолбэком) ---------- */
  const I18N =
    globalThis.PROS_I18N ||
    {
      t: (k) => k,
      lang: () => 'ru',
      setLang: () => {},
      onChange: () => () => {},
      applyI18n: () => {},
      init: async () => 'ru'
    };
  /** Перевод по ключу словаря I18N. */
  const t = (key, vars) => I18N.t(key, vars);

  const PLATFORMS = [
    'universal',
    'avito',
    'telegram',
    'marketplace',
    'instagram',
    'linkedin'
  ];
  const platformLabel = (key) => t(`platform.${key}`);

  const TONES = ['expert', 'friendly', 'bold', 'formal', 'funny'];
  const toneLabel = (key) => t(`tone.${key}`);

  /* Доп. условия генерации (мультивыбор чипами). emojiMore/emojiNone
     взаимоисключающие — см. toggleCondition(). Метки — через t('cond.*'),
     инструкции для ИИ — на языке интерфейса (ru/en). */
  const GEN_CONDITIONS = [
    [
      'sellerShop',
      'Пиши от лица компании или магазина («мы», «у нас»), но без кричащих штампов телемагазина.',
      'Write from the perspective of a company or shop ("we", "our"), but without loud TV-shop clichés.'
    ],
    [
      'emojiMore',
      'Добавь в текст уместные эмодзи для живости, без фанатизма — максимум 1 эмодзи на абзац.',
      'Add appropriate emojis to make the text livelier, without overdoing it — at most 1 emoji per paragraph.'
    ],
    ['emojiNone', 'Не используй эмодзи вообще.', 'Do not use emojis at all.'],
    [
      'cta',
      'Добавь в конец чёткий призыв к действию (написать, позвонить, оставить заявку).',
      'Add a clear call to action at the end (write, call, leave a request).'
    ],
    [
      'list',
      'Оформи ключевые преимущества и характеристики списком.',
      'Format the key advantages and specs as a list.'
    ],
    [
      'short',
      'Сделай текст коротким и ёмким, без лишних слов.',
      'Make the text short and concise, without unnecessary words.'
    ],
    [
      'benefit',
      'Сделай акцент на выгоде для клиента: что он получит и как это улучшит его жизнь.',
      'Focus on the customer benefit: what they get and how it improves their life.'
    ]
  ];
  const GEN_CONDITION_KEYS = new Set(GEN_CONDITIONS.map(([key]) => key));
  const GEN_CONDITION_INSTRUCTION = {
    ru: Object.fromEntries(GEN_CONDITIONS.map(([key, ru]) => [key, ru])),
    en: Object.fromEntries(GEN_CONDITIONS.map(([key, , en]) => [key, en]))
  };

  /* Шаблоны-анкеты поля ввода задачи: подставляются при первом открытии
     виджета, при смене площадки и при переключении языка RU/EN, если
     пользователь ничего не написал (или в поле остался нетронутый шаблон).
     Тексты хранятся в словаре js/i18n.js (ключи prompt.tpl.*) отдельно
     для русского и английского языков. */
  const PROMPT_TEMPLATE_KEYS = ['universal', 'avito', 'marketplace', 'linkedin'];
  /* Площадки без собственной анкеты используют универсальный шаблон. */
  const PROMPT_PLATFORM_KEY = {
    universal: 'universal',
    avito: 'avito',
    marketplace: 'marketplace',
    linkedin: 'linkedin',
    b2b: 'linkedin',
    telegram: 'universal',
    instagram: 'universal'
  };
  /* Устаревшие варианты шаблона (до переноса в словарь) — тоже считаем поле
     нетронутым, чтобы после обновления не оставался старый текст. */
  const PROMPT_TEMPLATE_LEGACY = [
    'Product / service: \nMain benefits and details: \nPrice and terms: '
  ];

  /** Нормализация пробелов и переносов для сравнения шаблонов. */
  const normalizePrompt = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

  /** Шаблоны-анкеты для языка из словаря js/i18n.js. */
  function promptTemplatesFor(lang) {
    const dict = I18N.I18N?.[lang === 'en' ? 'en' : 'ru'] || {};
    const out = {};
    for (const key of PROMPT_TEMPLATE_KEYS) {
      const v = dict[`prompt.tpl.${key}`];
      if (typeof v === 'string' && v) out[key] = v;
    }
    return out;
  }

  /** Шаблон анкеты для площадки и текущего языка. */
  function promptTemplateFor(platform) {
    const dict = promptTemplatesFor(I18N.lang());
    const key = PROMPT_PLATFORM_KEY[platform] || 'universal';
    return dict[key] || dict.universal || '';
  }

  /** Пользователь тронул поле? (пусто или ровно один из шаблонов — не трогал) */
  function isPromptUntouched(value) {
    const v = normalizePrompt(value);
    if (!v) return true;
    const known = [
      ...Object.values(promptTemplatesFor('ru')),
      ...Object.values(promptTemplatesFor('en')),
      ...PROMPT_TEMPLATE_LEGACY
    ];
    return known.some((tpl) => normalizePrompt(tpl) === v);
  }

  /** Подставить шаблон текущей площадки, не затирая ввод пользователя. */
  function applyPromptTemplate() {
    if (!els.prompt) return;
    if (!isPromptUntouched(els.prompt.value)) return;
    const tpl = promptTemplateFor(els.platform?.value || state.platform);
    if (!tpl) return;
    if (els.prompt.value === tpl) {
      state.prompt = tpl;
      return;
    }
    els.prompt.value = tpl;
    state.prompt = tpl;
    saveDraft();
  }

  const DEFAULT_SETTINGS = {
    provider: 'cloud',
    cloudUrl: 'https://api.openai.com/v1',
    apiKey: '',
    cloudModel: 'gpt-4o-mini',
    imageModel: '',
    localUrl: 'http://localhost:11434/v1/chat/completions',
    localModel: 'llama3.1',
    localImageUrl: ''
  };

  /* ---------- Генерация изображений: пресеты и единицы ---------- */
  // 1 мм ≈ 3.78 px при 96 DPI
  const PX_PER_MM = 3.78;
  const IMG_PRESETS = [
    { key: 'ig_post', w: 1080, h: 1080 },
    { key: 'ig_story', w: 1080, h: 1920 },
    { key: 'yt_thumb', w: 1280, h: 720 },
    { key: 'custom', w: 0, h: 0 }
  ];
  const imgPresetLabel = (key) => t(`img.size.${key}`);

  /* Пресеты-модификаторы вкладки «Фото»: активный чип не засоряет поле ввода,
   * а его промпт склеивается с уточнением пользователя при отправке. */
  const IMG_STYLE_PRESETS = [
    {
      key: 'studio',
      prompt:
        'Professional e-commerce product photography, isolated on a clean neutral studio background, soft natural shadows, keep the main object completely unchanged'
    },
    {
      key: 'interior',
      prompt:
        'Place the main object naturally on a modern wooden table in a bright cozy room, soft daylight, keep the product details exact and unchanged'
    },
    {
      key: 'light',
      prompt:
        'Enhance lighting, color balance, sharpness and clarity, remove noise, professional photo retouching, keep the exact object without any modifications'
    }
  ];
  const imgStyleLabel = (key) => t(`img.${key}`);
  const IMG_STRENGTH_DEFAULT = 0.35;

  /* Реквизиты для донатов (ЮMoney) — берутся только из config.js. */
  const WALLET_RAW = String(CFG.links?.wallet || '').replace(/\s+/g, '');
  const WALLET_FMT = WALLET_RAW.replace(/(\d{4})(?=\d)/g, '$1 ');
  /** Подпись кошелька: из config.js для RU, локализованная для EN. */
  function walletLabel() {
    if (I18N.lang() === 'en') {
      return CFG.links?.walletLabelEn || t('donate.wallet');
    }
    return CFG.links?.walletLabel || t('donate.wallet');
  }
  /** Название платёжного метода: ЮMoney (RU) / YooMoney (EN). */
  function walletBrand() {
    return I18N.lang() === 'en' ? 'YooMoney' : 'ЮMoney';
  }

  /* Ссылка на оплату доната (из неё же строится QR-код). */
  const PAY_URL = String(CFG.links?.DONATE_PAYMENT_URL || '').trim();

  /* =======================================================================
   * СОСТОЯНИЕ ВИДЖЕТА
   * ===================================================================== */
  const state = {
    visible: false,
    collapsed: false,
    loading: false,
    x: 140,
    y: 120,
    w: 420,
    h: 600,
    theme: 'dark',
    view: 'login', // login | main | settings | reviews | donate | admin
    prompt: '',
    result: '',
    platform: 'universal',
    tone: 'expert',
    conditions: [], // активные ключи доп. условий генерации (чипы)
    photo: null, // data:image/jpeg;base64,... — прикреплённый фото-референс
    photoBusy: false,
    rateRating: 0, // оценка в окне «Оценить расширение» (0 — не выбрана)
    user: null, // { userId, name, role, hasDonated }
    lastUser: null, // прошлый вход: { userId, name } — для быстрого входа
    reviewRating: 5,
    adminToken: null, // токен админ-сессии (восстанавливается через background после F5)
    resultHeight: 0, // пользовательская высота поля результата (px)
    genMode: 'text', // 'text' | 'photo' — вкладка «Текст / Фото»
    image: {
      preset: 'ig_post',
      w: 1080, // всегда храним в px
      h: 1080,
      unit: 'px', // 'px' | 'mm' — единицы отображения полей
      count: 1,
      srcPhoto: null, // исходное фото для img2img: data:image/jpeg;base64,...
      srcBusy: false,
      strength: 0.35 // сила изменений (0.15–0.75) при прикреплённом фото
    },
    imgPrompt: '', // черновик промта генерации изображений
    imgStyle: null, // активный пресет-модификатор (ключ из IMG_STYLE_PRESETS)
    imgResults: [], // массив data-URL сгенерированных изображений
    imgResultsBefore: '' // исходное фото для слайдера «До/После» (режим img2img)
  };

  /** UUID без Math.random. */
  function safeUuid() {
    try {
      return globalThis.crypto.randomUUID();
    } catch {
      return `id-${Date.now()}-${Math.floor(performance.now() * 1000)}`;
    }
  }

  let panel, els = {};
  let shadowRoot = null; // закрытый Shadow DOM (доступен только из замыкания)
  let prevSize = null; // размер окна до сворачивания
  let pendingOpen = false; // клик по иконке пришёл до завершения init()
  let modalDrag = { x: 0, y: 0 }; // смещение перетаскиваемой модалки
  let activeModal = null; // { type: 'doc' | 'donate' | 'rate', key? } — для перерисовки
  let settingsDirty = false; // пользователь начал править поля настроек ИИ
  let suppressSettingsFill = false; // не перезаписывать форму настроек (смена языка)
  let storedApiKey = ''; // сохранённый API-ключ (в поле не показывается)

  /* =======================================================================
   * МОДУЛИ (js/utils.js, js/storage.js, js/api.js, js/ui.js)
   * Подключены в manifest.json до content.js. Деструктуризация с фолбэком:
   * если модуль не загрузился, виджет продолжит работать на резервных
   * реализациях и не «уронит» страницу сайта.
   * ===================================================================== */
  const UTILS = globalThis.PROS_UTILS || {};
  const esc =
    UTILS.esc ||
    ((s) =>
      String(s ?? '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      })[c]));
  const clamp = UTILS.clamp || ((v, min, max) => Math.min(Math.max(v, min), max));
  const debounce =
    UTILS.debounce ||
    ((fn, ms) => {
      let t;
      return (...a) => {
        clearTimeout(t);
        t = setTimeout(() => fn(...a), ms);
      };
    });
  const fmtChatTime =
    UTILS.fmtChatTime ||
    ((iso) => {
      try {
        return new Date(iso).toLocaleString('ru-RU');
      } catch {
        return '';
      }
    });
  const fmtDateTime = UTILS.fmtDateTime || fmtChatTime;

  const STORE = globalThis.PROS_STORE || {
    async get(keys) {
      try { return (await chrome.storage.local.get(keys)) || {}; } catch { return {}; }
    },
    async set(items) {
      try { await chrome.storage.local.set(items); return true; } catch { return false; }
    },
    async remove(keys) {
      try { await chrome.storage.local.remove(keys); return true; } catch { return false; }
    }
  };

  const API = globalThis.PROS_API || {
    async send(type, payload) {
      try {
        return await chrome.runtime.sendMessage({ type, payload });
      } catch {
        return { ok: false, error: t('common.serviceUnavailable') };
      }
    }
  };
  const sendRaw = API.send;

  /* Привилегированные команды: к payload автоматически добавляется токен
     админ-сессии (выдаётся background только после ввода пароля). */
  const ADMIN_ACTIONS = new Set([
    'PROS_ADMIN_DATA',
    'PROS_ADMIN_TOGGLE_DONATE',
    'PROS_ADMIN_DELETE_USER',
    'PROS_ADMIN_DELETE_REVIEW',
    'PROS_CHAT_THREADS',
    'PROS_CHAT_READ',
    'PROS_CHAT_REPLY',
    'PROS_CHAT_ALL',
    'PROS_ADMIN_CHECK',
    'PROS_ADMIN_LOGOUT'
  ]);
  const send = (type, payload) => {
    const data = ADMIN_ACTIONS.has(type)
      ? { ...(payload || {}), adminToken: state.adminToken }
      : payload;
    return sendRaw(type, data);
  };

  const UI = globalThis.PROS_UI || {};
  const setBtnLoading =
    UI.setBtnLoading ||
    ((btn, on) => {
      if (!btn) return;
      btn.classList.toggle('is-loading', on);
      btn.disabled = on;
    });
  const setStatus =
    UI.setStatus ||
    ((el, text, type) => {
      if (!el) return;
      el.hidden = false;
      el.className = 'pros-status' + (type ? ` is-${type}` : '');
      el.textContent = text;
    });
  const copyText =
    UI.copyText ||
    (async (text) => {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    });

  /* Генератор QR-кода (js/qrcode.js) с безопасным фолбэком. */
  const QR = globalThis.PROS_QR || { toSvg: () => '' };

  const $ = (sel) => panel.querySelector(sel);
  const $$ = (sel) => [...panel.querySelectorAll(sel)];

  async function loadCss() {
    // styles.css подключён в манифест как content script CSS, но он применяется
    // к document, а не к Shadow DOM. Поэтому читаем файл и инлайним в <style>.
    try {
      const res = await fetch(chrome.runtime.getURL('styles.css'));
      if (res.ok) return await res.text();
    } catch {
      /* фолбэк ниже */
    }
    return FALLBACK_CSS;
  }

  /* Минимальный резерв, если styles.css недоступен (виджет останется рабочим) */
  const FALLBACK_CSS = `
    .pros-panel{position:fixed;top:0;left:0;display:flex;flex-direction:column;
    font:13px system-ui;color:#e9ecf3;background:rgba(19,22,31,.92);
    border:1px solid rgba(255,255,255,.14);border-radius:18px;padding:12px;min-width:340px}
    .pros-view[hidden]{display:none}.pros-input{width:100%;padding:8px;margin:4px 0}
    .pros-btn{padding:8px 12px;margin:4px 4px 4px 0;cursor:pointer}
    .pros-table{width:100%;border-collapse:collapse}.pros-table td,.pros-table th{padding:4px;border-bottom:1px solid #444}
  `;

  async function loadState() {
    // ВАЖНО: chrome.storage.session недоступен из content script,
    // поэтому черновик и результат храним в storage.local (см. js/storage.js).
    const local = await STORE.get([
      'prosPosition',
      'prosTheme',
      'prosUser',
      'prosLastUser',
      'prosPrompt',
      'prosResult',
      'prosResultHeight',
      'prosImgPrompt',
      'prosImgResults',
      'prosImgResultsBefore',
      'prosGenActive'
    ]);
    if (local.prosPosition) Object.assign(state, local.prosPosition);
    if (local.prosTheme === 'light' || local.prosTheme === 'dark') {
      state.theme = local.prosTheme;
    }
    if (local.prosUser) state.user = local.prosUser;
    if (local.prosLastUser) state.lastUser = local.prosLastUser;
    state.prompt = local.prosPrompt || '';
    state.result = local.prosResult || '';
    state.imgPrompt = local.prosImgPrompt || '';
    if (Array.isArray(local.prosImgResults)) state.imgResults = local.prosImgResults;
    state.imgResultsBefore = local.prosImgResultsBefore || '';
    if (Number.isFinite(local.prosResultHeight) && local.prosResultHeight > 0) {
      state.resultHeight = Math.round(local.prosResultHeight);
    }

    // Роль администратора из storage.local не принимается на веру:
    // background подтверждает активную админ-сессию (она хранится в
    // chrome.storage.session с TTL 24 часа и переживает F5/сон SW).
    if (state.user?.role === 'admin') {
      const chk = await send('PROS_ADMIN_CHECK');
      if (chk?.ok) {
        if (chk.adminToken) state.adminToken = chk.adminToken;
      } else {
        state.user = null;
        state.adminToken = null;
        STORE.remove(['prosUser', 'prosAdminToken']);
      }
    }

    // Зависший флаг генерации (например, после перезапуска SW) не должен
    // оставлять кнопку в состоянии «Генерирую…»: гасим его при загрузке.
    if (local.prosGenActive) STORE.set({ prosGenActive: false });
  }

  const savePosition = debounce(() => {
    STORE.set({
      prosPosition: { x: state.x, y: state.y, w: state.w, h: state.h }
    });
  }, 250);

  const saveDraft = debounce(() => {
    STORE.set({ prosPrompt: state.prompt, prosResult: state.result });
  }, 400);

  /* Черновик генерации изображений: промт и готовые картинки переживают
     перезагрузку виджета (data-URL могут быть тяжёлыми — пишем с задержкой
     и только по факту генерации, STORE.set перехватывает ошибки квоты). */
  const saveImgPrompt = debounce(() => {
    STORE.set({ prosImgPrompt: state.imgPrompt });
  }, 400);

  /* =======================================================================
   * ИКОНКИ (inline SVG)
   * ===================================================================== */
  const ICONS = {
    theme: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M4.9 4.9l2.1 2.1m10 10 2.1 2.1m0-14.2-2.1 2.1m-10 10-2.1 2.1"/></svg>',
    minimize: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>',
    crown: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M3 7l4.5 4L12 4l4.5 7L21 7l-2 12H5L3 7Z"/></svg>',
    paperclip: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5 12.6 20a5 5 0 0 1-7-7l8.8-8.8a3.4 3.4 0 0 1 4.8 4.8l-8.8 8.8a1.8 1.8 0 0 1-2.5-2.5l8-8"/></svg>',
    heart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20.3 4.6 13a4.6 4.6 0 0 1 6.5-6.5l.9.9.9-.9A4.6 4.6 0 0 1 19.4 13Z"/></svg>',
    star: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="m12 3.6 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8L3.5 9.8l5.9-.9Z"/></svg>'
  };

  const LOGO_URL = chrome.runtime.getURL('logo.png');

  /* =======================================================================
   * РАЗМЕТКА
   * ===================================================================== */
  function template() {
    const opts = (list, cur, labelFn) =>
      list
        .map((v) => {
          const key = Array.isArray(v) ? v[0] : v && typeof v === 'object' ? v.key : v;
          const label = labelFn ? labelFn(key) : v[1];
          return `<option value="${key}"${key === cur ? ' selected' : ''}>${esc(label)}</option>`;
        })
        .join('');

    return `
<div class="pros-panel is-hidden" data-theme="${esc(state.theme)}" data-view="login">

  <!-- ================= ШАПКА (drag-zone) ================= -->
  <header class="pros-header">
    <div class="pros-brand">
      <img class="pros-logo" src="${LOGO_URL}" alt="Pros">
      <span class="pros-title">Pros <em data-i18n="title.tagline">${esc(t('title.tagline'))}</em></span>
    </div>
    <div class="pros-actions">
      <span class="pros-userchip" data-act="profile" hidden></span>
      <button class="pros-icon" data-act="theme" data-i18n-title="title.theme" title="${esc(t('title.theme'))}">${ICONS.theme}</button>
      <button class="pros-icon" data-act="settings" data-i18n-title="title.settings" title="${esc(t('title.settings'))}" hidden>${ICONS.settings}</button>
      <button class="pros-icon" data-act="minimize" data-i18n-title="title.minimize" title="${esc(t('title.minimize'))}">${ICONS.minimize}</button>
      <button class="pros-icon" data-act="close" data-i18n-title="title.close" title="${esc(t('title.close'))}">${ICONS.close}</button>
    </div>
  </header>

  <!-- ================= ТЕЛО ================= -->
  <div class="pros-body">

    <!-- ---------- ЭКРАН ВХОДА / РЕГИСТРАЦИИ ---------- -->
    <section class="pros-view pros-login" data-view="login">
      <!-- Скрытый «премиум-режим»: маленькая корона в углу экрана входа -->
      <button class="pros-premium-toggle" id="premium-toggle"
              data-i18n-title="login.premiumTitle" data-i18n-aria="login.premiumTitle"
              title="${esc(t('login.premiumTitle'))}" aria-label="${esc(t('login.premiumTitle'))}">${ICONS.crown}</button>

      <img class="pros-logo" src="${LOGO_URL}" alt="Pros">
      <h2 data-i18n="login.title">${esc(t('login.title'))}</h2>
      <p data-i18n="login.subtitle">${esc(t('login.subtitle'))}</p>

      <!-- Быстрый вход: пользователь уже регистрировался на этом устройстве -->
      <div class="pros-card" id="login-quick-box" hidden>
        <span class="pros-label" data-i18n="login.welcome">${esc(t('login.welcome'))}</span>
        <button id="quick-login-btn" class="pros-btn pros-btn--primary">
          <span class="pros-btn__spinner"></span>
          <span class="pros-btn__label" id="quick-login-label" data-i18n="login.continue">${esc(t('login.continue'))}</span>
        </button>
        <button id="quick-other-btn" class="pros-linkbtn" data-i18n="login.other">${esc(t('login.other'))}</button>
      </div>

      <div class="pros-card" id="login-user-box">
        <label class="pros-field">
          <span class="pros-label" data-i18n="login.name">${esc(t('login.name'))}</span>
          <input id="login-name" class="pros-input" maxlength="40"
                 data-i18n-ph="login.namePh" placeholder="${esc(t('login.namePh'))}" autocomplete="username">
        </label>
        <label class="pros-field">
          <span class="pros-label"><span data-i18n="login.email">${esc(t('login.email'))}</span> <span class="pros-optional" data-i18n="login.optional">${esc(t('login.optional'))}</span></span>
          <input id="login-email" class="pros-input" type="email" maxlength="80"
                 placeholder="you@example.com" autocomplete="email">
        </label>
        <button id="login-btn" class="pros-btn pros-btn--primary">
          <span class="pros-btn__spinner"></span>
          <span class="pros-btn__label" data-i18n="login.submit">${esc(t('login.submit'))}</span>
        </button>
        <p class="pros-hint" data-i18n="login.hint">${esc(t('login.hint'))}</p>
        <div id="login-status" class="pros-status" hidden></div>
      </div>

      <div class="pros-card" id="login-admin-box" hidden>
        <span class="pros-label" data-i18n="login.adminMode">${esc(t('login.adminMode'))}</span>
        <input id="login-admin-pass" class="pros-input" type="password"
               data-i18n-ph="login.adminPass" placeholder="${esc(t('login.adminPass'))}">
        <button id="login-admin-btn" class="pros-btn pros-btn--gold">
          <span class="pros-btn__spinner"></span>
          <span class="pros-btn__label" data-i18n="login.adminSubmit">${esc(t('login.adminSubmit'))}</span>
        </button>
        <div id="login-admin-status" class="pros-status" hidden></div>
      </div>
    </section>

    <!-- ---------- ГЛАВНЫЙ ЭКРАН ---------- -->
    <section class="pros-view" data-view="main" hidden>
      <div class="pros-view-head">
        <span class="pros-label" data-i18n="main.describe">${esc(t('main.describe'))}</span>
        <!-- Вкладки «Текст / Фото» — строго по центру строки заголовка -->
        <div class="pros-tabs" id="gen-tabs" role="tablist" data-i18n-aria="tab.generationMode" aria-label="${esc(t('tab.generationMode'))}">
          <button type="button" data-gmode="text" class="is-active" role="tab" aria-selected="true" data-i18n="tab.text">${esc(t('tab.text'))}</button>
          <button type="button" data-gmode="photo" role="tab" aria-selected="false" data-i18n="tab.photo">${esc(t('tab.photo'))}</button>
        </div>
        <div class="pros-support-actions">
          <button type="button" class="pros-mini-btn pros-mini-btn--heart"
                  data-act="donate" data-i18n-title="btn.donate" title="${esc(t('btn.donate'))}">
            ${ICONS.heart}<span data-i18n="btn.donate">${esc(t('btn.donate'))}</span>
          </button>
          <button type="button" class="pros-mini-btn pros-mini-btn--star"
                  data-act="rate" data-i18n-title="btn.rate" title="${esc(t('btn.rate'))}">
            ${ICONS.star}<span data-i18n="btn.rate">${esc(t('btn.rate'))}</span>
          </button>
        </div>
      </div>
      <!-- ===== Блок текстовой генерации (скрывается на вкладке «Фото») ===== -->
      <div id="pros-text-panel">
      <textarea id="pros-prompt" class="pros-input" rows="4"
        data-i18n-ph="prompt.ph" placeholder="${esc(t('prompt.ph'))}"></textarea>

      <!-- Фото-референс: кнопка, drag-and-drop, вставка из буфера (Ctrl+V) -->
      <div class="pros-photo" id="photo-box">
        <input type="file" id="photo-input" accept="image/*" hidden>
        <div class="pros-photo__controls">
          <button type="button" id="photo-add" class="pros-btn pros-btn--ghost pros-btn--sm">
            ${ICONS.paperclip}<span data-i18n="photo.add">${esc(t('photo.add'))}</span>
          </button>
          <span class="pros-photo__status" id="photo-status" hidden data-i18n="photo.processing">${esc(t('photo.processing'))}</span>
        </div>
        <div class="pros-photo__chip" id="photo-preview" hidden>
          <img id="photo-thumb" class="pros-photo__thumb" alt="Pros">
          <span class="pros-photo__chip-label" data-i18n="photo.attached">${esc(t('photo.attached'))}</span>
          <button type="button" id="photo-remove" class="pros-photo__remove"
                  data-i18n-title="photo.remove" data-i18n-aria="photo.remove"
                  title="${esc(t('photo.remove'))}" aria-label="${esc(t('photo.remove'))}">×</button>
        </div>
        <p class="pros-hint pros-photo__hint" id="photo-hint" data-i18n="photo.hint">
          ${esc(t('photo.hint'))}
        </p>
      </div>

      <div class="pros-row">
        <label class="pros-field">
          <span class="pros-label" data-i18n="field.platform">${esc(t('field.platform'))}</span>
          <span class="pros-select-wrap">
            <select id="pros-platform" class="pros-input">${opts(PLATFORMS, state.platform, platformLabel)}</select>
          </span>
        </label>
        <label class="pros-field">
          <span class="pros-label" data-i18n="field.tone">${esc(t('field.tone'))}</span>
          <span class="pros-select-wrap">
            <select id="pros-tone" class="pros-input">${opts(TONES, state.tone, toneLabel)}</select>
          </span>
        </label>
      </div>

      <!-- Доп. условия генерации: множественный выбор -->
      <div class="pros-chips" id="gen-conditions" role="group" data-i18n-aria="cond.group" aria-label="${esc(t('cond.group'))}">
        ${GEN_CONDITIONS.map(
          ([key]) =>
            `<button type="button" class="pros-chip" data-cond="${key}" aria-pressed="false">${esc(t(`cond.${key}`))}</button>`
        ).join('')}
      </div>

      <button id="pros-generate" class="pros-btn pros-btn--primary">
        <span class="pros-btn__spinner"></span>
        <span class="pros-btn__label" data-i18n="btn.generate">${esc(t('btn.generate'))}</span>
      </button>

      <!-- Статус генерации + кнопка «Остановить» -->
      <div class="pros-genbar" id="gen-bar" hidden>
        <span class="pros-genbar__status" id="gen-status" data-i18n="gen.stage0">${esc(t('gen.stage0'))}</span>
        <button id="gen-stop" class="pros-btn pros-btn--ghost pros-btn--sm" data-i18n="btn.stop">${esc(t('btn.stop'))}</button>
      </div>

      <div class="pros-result-wrap">
        <div class="pros-result-head">
          <span class="pros-label" data-i18n="result.title">${esc(t('result.title'))}</span>
          <span class="pros-count" id="result-count" hidden>0</span>
          <button id="pros-copy" class="pros-btn pros-btn--ghost pros-btn--sm" disabled>${ICONS.copy}<span data-i18n="result.copy">${esc(t('result.copy'))}</span></button>
          <button id="pros-clear" class="pros-btn pros-btn--ghost pros-btn--sm" disabled data-i18n="result.clear">${esc(t('result.clear'))}</button>
        </div>
        <!-- Ручки изменения высоты результата (верхняя и нижняя полосы) -->
        <div class="pros-resizer-top" data-i18n-title="resizer.hint" title="${esc(t('resizer.hint'))}"></div>
        <textarea id="pros-result" class="pros-result" rows="6" spellcheck="false"
          data-i18n-ph="result.ph" placeholder="${esc(t('result.ph'))}"></textarea>
        <div class="pros-resizer-bottom" data-i18n-title="resizer.hint" title="${esc(t('resizer.hint'))}"></div>
        <div id="pros-vision-notice" hidden></div>
        <div id="result-msg" class="pros-status pros-result-msg" hidden></div>

        <!-- Быстрые кнопки доработки в 1 клик -->
        <div class="pros-quick" id="quick-actions" hidden>
          <button class="pros-btn pros-btn--ghost pros-btn--sm" data-refine="short" data-i18n="refine.short">${esc(t('refine.short'))}</button>
          <button class="pros-btn pros-btn--ghost pros-btn--sm" data-refine="detailed" data-i18n="refine.detailed">${esc(t('refine.detailed'))}</button>
          <button class="pros-btn pros-btn--ghost pros-btn--sm" data-refine="emojiMore" data-i18n="refine.emojiMore">${esc(t('refine.emojiMore'))}</button>
          <button class="pros-btn pros-btn--ghost pros-btn--sm" data-refine="emojiLess" data-i18n="refine.emojiLess">${esc(t('refine.emojiLess'))}</button>
          <button class="pros-btn pros-btn--ghost pros-btn--sm" data-refine="cta" data-i18n="refine.cta">${esc(t('refine.cta'))}</button>
          <button class="pros-btn pros-btn--ghost pros-btn--sm" data-refine="list" data-i18n="refine.list">${esc(t('refine.list'))}</button>
          <button class="pros-btn pros-btn--ghost pros-btn--sm" data-refine="another" data-i18n="refine.another">${esc(t('refine.another'))}</button>
        </div>
      </div>
      </div>
      <!-- ===== Конец блока текстовой генерации ===== -->

      <!-- ===== Панель генерации изображений (вкладка «Фото») ===== -->
      <div id="pros-image-panel" hidden>
        <textarea id="pros-img-prompt" class="pros-input" rows="4"
          data-i18n-ph="img.ph" placeholder="${esc(t('img.ph'))}"></textarea>

        <!-- Пресеты-модификаторы (toggle; промпт пресета не подставляется в поле ввода) -->
        <div class="pros-img-styles" id="img-style-presets" role="group" data-i18n-aria="img.presets" aria-label="${esc(t('img.presets'))}">
          ${IMG_STYLE_PRESETS.map(
            (p) =>
              `<button type="button" class="pros-chip" data-img-style="${p.key}" aria-pressed="false">${esc(imgStyleLabel(p.key))}</button>`
          ).join('')}
        </div>

        <!-- Исходное фото (img2img): Drag & Drop и выбор файла -->
        <div class="pros-img-src" id="img-src-box">
          <input type="file" id="img-src-input" accept="image/*" hidden>
          <div class="pros-img-src__controls">
            <button type="button" id="img-src-add" class="pros-btn pros-btn--ghost pros-btn--sm">
              ${ICONS.paperclip}<span data-i18n="img.srcAttach">${esc(t('img.srcAttach'))}</span>
            </button>
            <span class="pros-photo__status" id="img-src-status" hidden data-i18n="photo.processing">${esc(t('photo.processing'))}</span>
          </div>
          <div class="pros-photo__chip" id="img-src-preview" hidden>
            <img id="img-src-thumb" class="pros-photo__thumb" alt="Pros">
            <span class="pros-photo__chip-label" data-i18n="img.srcLabel">${esc(t('img.srcLabel'))}</span>
            <button type="button" id="img-src-remove" class="pros-photo__remove"
                    data-i18n-title="photo.remove" data-i18n-aria="photo.remove"
                    title="${esc(t('photo.remove'))}" aria-label="${esc(t('photo.remove'))}">×</button>
          </div>
          <p class="pros-hint pros-photo__hint" id="img-src-hint" data-i18n="img.srcHint">
            ${esc(t('img.srcHint'))}
          </p>
        </div>

        <!-- Сила изменений: показывается только при прикреплённом фото -->
        <label class="pros-field pros-img-strength" id="img-strength-wrap" hidden>
          <span class="pros-label"><span data-i18n="img.strength">${esc(t('img.strength'))}:</span> <b id="img-strength-val">0.35</b></span>
          <input id="img-strength" class="pros-range" type="range"
                 min="0.15" max="0.75" step="0.05" value="0.35">
        </label>

        <label class="pros-field">
          <span class="pros-label" data-i18n="img.size">${esc(t('img.size'))}</span>
          <span class="pros-select-wrap">
            <select id="img-preset" class="pros-input">
              ${IMG_PRESETS.map(
                (p) => `<option value="${p.key}"${p.key === state.image.preset ? ' selected' : ''}>${esc(imgPresetLabel(p.key))}</option>`
              ).join('')}
            </select>
          </span>
        </label>

        <div class="pros-row">
          <label class="pros-field">
            <span class="pros-label" data-i18n="img.width">${esc(t('img.width'))}</span>
            <input id="img-w" class="pros-input" type="number" min="1" max="100000" step="any" value="1080">
          </label>
          <label class="pros-field">
            <span class="pros-label" data-i18n="img.height">${esc(t('img.height'))}</span>
            <input id="img-h" class="pros-input" type="number" min="1" max="100000" step="any" value="1080">
          </label>
          <div class="pros-field pros-img-unit">
            <span class="pros-label" data-i18n="img.units">${esc(t('img.units'))}</span>
            <div class="pros-seg" id="img-unit" role="group" data-i18n-aria="img.unitsGroup" aria-label="${esc(t('img.unitsGroup'))}">
              <button type="button" data-u="px" class="is-active">px</button>
              <button type="button" data-u="mm" data-i18n="img.mm">${esc(t('img.mm'))}</button>
            </div>
          </div>
        </div>

        <div class="pros-row">
          <div class="pros-field">
            <span class="pros-label" data-i18n="img.count">${esc(t('img.count'))}</span>
            <div class="pros-seg" id="img-count" role="group" data-i18n-aria="img.countGroup" aria-label="${esc(t('img.countGroup'))}">
              ${[1, 2, 3, 4]
                .map((n) => `<button type="button" data-n="${n}"${n === 1 ? ' class="is-active"' : ''}>${n}</button>`)
                .join('')}
            </div>
          </div>
        </div>

        <div class="pros-row">
          <button id="pros-img-generate" class="pros-btn pros-btn--primary">
            <span class="pros-btn__spinner"></span>
            <span class="pros-btn__label" data-i18n="img.generate">${esc(t('img.generate'))}</span>
          </button>
          <button id="img-stop" class="pros-btn pros-btn--ghost pros-btn--sm" hidden data-i18n="btn.stop">${esc(t('btn.stop'))}</button>
        </div>

        <div id="img-msg" class="pros-status" hidden></div>
        <div id="pros-img-result" class="pros-img-results"></div>
      </div>
      <!-- ===== Конец панели генерации изображений ===== -->

      <!-- История последних генераций -->
      <div class="pros-history" id="history-wrap" hidden>
        <div class="pros-result-head">
          <span class="pros-label" data-i18n="history.title">${esc(t('history.title'))}</span>
          <button id="history-clear" class="pros-btn pros-btn--ghost pros-btn--sm" data-i18n="result.clear">${esc(t('result.clear'))}</button>
        </div>
        <div id="history-list"></div>
      </div>
    </section>

    <!-- ---------- ПРОФИЛЬ ---------- -->
    <section class="pros-view" data-view="profile" hidden>
      <div class="pros-profile">
        <img class="pros-profile__avatar" src="${LOGO_URL}" alt="">
        <div class="pros-profile__meta">
          <span class="pros-profile__name" id="profile-name"></span>
          <span class="pros-profile__uid" id="profile-uid"></span>
          <span class="pros-profile__role" id="profile-role"></span>
        </div>
        <div class="pros-support-actions pros-support-actions--profile">
          <button type="button" class="pros-mini-btn pros-mini-btn--heart"
                  data-act="donate" data-i18n-title="btn.donate" title="${esc(t('btn.donate'))}">
            ${ICONS.heart}<span data-i18n="btn.donate">${esc(t('btn.donate'))}</span>
          </button>
          <button type="button" class="pros-mini-btn pros-mini-btn--star"
                  data-act="rate" data-i18n-title="btn.rate" title="${esc(t('btn.rate'))}">
            ${ICONS.star}<span data-i18n="btn.rate">${esc(t('btn.rate'))}</span>
          </button>
        </div>
      </div>

      <div class="pros-card pros-profile__card">
        <div class="pros-profile__row">
          <span data-i18n="profile.name">${esc(t('profile.name'))}</span><b id="profile-name-2"></b>
        </div>
        <div class="pros-profile__row">
          <span>User ID</span><b class="pros-uid" id="profile-uid-2"></b>
        </div>
        <div class="pros-profile__row" id="profile-email-row">
          <span>Email</span><b id="profile-email"></b>
        </div>
        <div class="pros-profile__row">
          <span data-i18n="profile.status">${esc(t('profile.status'))}</span><b id="profile-status"></b>
        </div>
        <div class="pros-profile__row" id="profile-date-row">
          <span data-i18n="profile.since">${esc(t('profile.since'))}</span><b id="profile-date"></b>
        </div>
      </div>

      <!-- Подсказка по настройке ИИ (только для обычных пользователей) -->
      <div class="pros-ai-help" id="profile-ai-help">
        <b data-i18n="profile.aiHelpTitle">${esc(t('profile.aiHelpTitle'))}</b>
        <p data-i18n="profile.aiHelpText">${esc(t('profile.aiHelpText'))}</p>
        <button class="pros-btn pros-btn--ghost pros-btn--sm" data-goto-chat data-i18n="profile.gotoChat">
          ${esc(t('profile.gotoChat'))}
        </button>
      </div>

      <div class="pros-profile__actions">
        <button id="profile-settings" class="pros-btn pros-btn--ghost pros-btn--sm" data-i18n="profile.aiSettings">
          ${esc(t('profile.aiSettings'))}
        </button>
        <button id="profile-logout" class="pros-btn pros-btn--ghost pros-btn--sm" data-i18n="profile.logout">
          ${esc(t('profile.logout'))}
        </button>
        <button id="profile-delete" class="pros-btn pros-btn--ghost pros-btn--danger pros-btn--sm" data-i18n="profile.delete">
          ${esc(t('profile.delete'))}
        </button>
      </div>
      <div id="profile-msg" class="pros-status" hidden></div>
    </section>

    <!-- ---------- НАСТРОЙКИ ИИ ---------- -->
    <section class="pros-view" data-view="settings" hidden>
      <div class="pros-seg" id="pros-provider">
        <button data-p="cloud" class="is-active" data-i18n="set.cloud">${esc(t('set.cloud'))}</button>
        <button data-p="local" data-i18n="set.local">${esc(t('set.local'))}</button>
      </div>

      <div class="pros-pane" data-pane="cloud">
        <label class="pros-field"><span class="pros-label">Base URL</span>
          <input id="set-cloud-url" class="pros-input" placeholder="https://api.openai.com/v1"></label>
        <label class="pros-field"><span class="pros-label" data-i18n="set.apiKey">${esc(t('set.apiKey'))}</span>
          <input id="set-api-key" class="pros-input" type="password" placeholder="sk-..."></label>
        <label class="pros-field"><span class="pros-label" data-i18n="set.model">${esc(t('set.model'))}</span>
          <input id="set-cloud-model" class="pros-input" list="pros-cloud-models" placeholder="gpt-4o-mini">
          <datalist id="pros-cloud-models">
            <option value="gpt-4o-mini"></option>
            <option value="gpt-4o"></option>
            <option value="deepseek-chat"></option>
            <option value="meta-llama/llama-3.1-70b-instruct"></option>
          </datalist>
        </label>
        <label class="pros-field"><span class="pros-label" data-i18n="set.imageModel">${esc(t('set.imageModel'))}</span>
          <input id="set-image-model" class="pros-input"
            data-i18n-ph="set.imageModelPh" placeholder="${esc(t('set.imageModelPh'))}">
          <span class="pros-hint" data-i18n="set.imageModelHint">${esc(t('set.imageModelHint'))}</span>
        </label>
      </div>

      <div class="pros-pane" data-pane="local" hidden>
        <label class="pros-field"><span class="pros-label" data-i18n="set.localUrl">${esc(t('set.localUrl'))}</span>
          <input id="set-local-url" class="pros-input" placeholder="http://localhost:11434/v1/chat/completions"></label>
        <label class="pros-field"><span class="pros-label" data-i18n="set.localImageUrl">${esc(t('set.localImageUrl'))}</span>
          <input id="set-local-image-url" class="pros-input" placeholder="http://127.0.0.1:7860">
          <span class="pros-hint" data-i18n="set.localImageHint">${esc(t('set.localImageHint'))}</span></label>
        <label class="pros-field"><span class="pros-label" data-i18n="set.model">${esc(t('set.model'))}</span>
          <input id="set-local-model" class="pros-input" placeholder="llama3.1"></label>
        <p class="pros-hint" data-i18n-html="set.localHint">${t('set.localHint')}</p>
      </div>

      <div class="pros-row">
        <button id="set-test" class="pros-btn pros-btn--ghost" data-i18n="set.test">${esc(t('set.test'))}</button>
        <button id="set-save" class="pros-btn pros-btn--primary" data-i18n="set.save">${esc(t('set.save'))}</button>
      </div>
      <div id="set-status" class="pros-status" hidden></div>

      <!-- Подсказка по настройке ИИ (только для обычных пользователей) -->
      <div class="pros-ai-help" id="settings-ai-help">
        <b data-i18n="profile.aiHelpTitle">${esc(t('profile.aiHelpTitle'))}</b>
        <p data-i18n="profile.aiHelpText">${esc(t('profile.aiHelpText'))}</p>
        <button class="pros-btn pros-btn--ghost pros-btn--sm" data-goto-chat data-i18n="profile.gotoChat">
          ${esc(t('profile.gotoChat'))}
        </button>
      </div>

      <!-- Аккаунт -->
      <div class="pros-account">
        <span class="pros-hint" id="account-info"></span>
        <button id="logout-btn" class="pros-btn pros-btn--ghost pros-btn--danger pros-btn--sm" data-i18n="set.logout">
          ${esc(t('set.logout'))}
        </button>
      </div>
    </section>

    <!-- ---------- ОТЗЫВЫ ---------- -->
    <section class="pros-view" data-view="reviews" hidden>
      <span class="pros-label" data-i18n="review.title">${esc(t('review.title'))}</span>
      <div class="pros-stars" id="review-stars">
        ${[1, 2, 3, 4, 5].map((n) => `<button data-star="${n}" class="${n <= 5 ? 'is-on' : ''}">★</button>`).join('')}
      </div>
      <textarea id="review-text" class="pros-input" rows="4" maxlength="1000"
        data-i18n-ph="review.ph" placeholder="${esc(t('review.ph'))}"></textarea>
      <button id="review-send" class="pros-btn pros-btn--primary" data-i18n="review.send">${esc(t('review.send'))}</button>
      <div id="review-status" class="pros-status" hidden></div>
      <p class="pros-hint" data-i18n="review.hint">${esc(t('review.hint'))}</p>
    </section>

    <!-- ---------- ПОДДЕРЖАТЬ АВТОРА ---------- -->
    <section class="pros-view" data-view="donate" hidden>
      <span class="pros-label" data-i18n="donate.title">${esc(t('donate.title'))}</span>
      <div class="pros-donate">
        <p class="pros-hint" data-i18n="donate.hint">${esc(t('donate.hint'))}</p>

        <!-- Реквизиты ЮMoney -->
        <div class="pros-wallet">
          <div class="pros-wallet__meta">
            <span class="pros-wallet__label" id="wallet-label">${esc(walletBrand())} · ${esc(walletLabel())}</span>
            <span class="pros-wallet__number" id="wallet-number">${esc(WALLET_FMT)}</span>
          </div>
          <button id="wallet-copy" class="pros-btn pros-btn--gold pros-btn--sm">
            ${ICONS.copy}<span data-i18n="donate.copyNumber">${esc(t('donate.copyNumber'))}</span>
          </button>
        </div>

        <div class="pros-donate__row">
          <button id="donate-mark" class="pros-btn pros-btn--primary" data-i18n="donate.mark">${esc(t('donate.mark'))}</button>
        </div>
        <div id="donate-status" class="pros-status" hidden></div>
      </div>
    </section>

    <!-- ---------- ЧАТ С ПОДДЕРЖКОЙ ---------- -->
    <section class="pros-view" data-view="chat" hidden>
      <div class="pros-chat">
        <div class="pros-chat__log" id="chat-log">
          <div class="pros-empty" data-i18n="chat.loading">${esc(t('chat.loading'))}</div>
        </div>
        <div class="pros-chat__composer">
          <textarea id="chat-input" class="pros-input" rows="2" maxlength="2000"
            data-i18n-ph="chat.ph" placeholder="${esc(t('chat.ph'))}"></textarea>
          <button id="chat-send" class="pros-btn pros-btn--primary pros-btn--sm" data-i18n="chat.send">${esc(t('chat.send'))}</button>
        </div>
        <button id="chat-end" class="pros-btn pros-btn--ghost pros-btn--sm pros-chat__end" hidden data-i18n="chat.end">
          ${esc(t('chat.end'))}
        </button>
      </div>
      <p class="pros-hint" data-i18n="chat.hint">${esc(t('chat.hint'))}</p>
    </section>

    <!-- ---------- АДМИН-ПАНЕЛЬ ---------- -->
    <section class="pros-view" data-view="admin" hidden>
      <div class="pros-seg" id="admin-tabs">
        <button data-t="users" class="is-active" data-i18n="admin.users">${esc(t('admin.users'))}</button>
        <button data-t="reviews" data-i18n="admin.reviews">${esc(t('admin.reviews'))}</button>
        <button data-t="chat"><span data-i18n="admin.requests">${esc(t('admin.requests'))}</span> <span id="chat-unread" class="pros-chat__count" hidden></span></button>
      </div>
      <div id="admin-stats" class="pros-stats"></div>
      <div id="admin-cloud" class="pros-hint"></div>
      <div id="admin-content"></div>
      <div class="pros-row">
        <button id="admin-refresh" class="pros-btn pros-btn--ghost pros-btn--sm" data-i18n="admin.refresh">${esc(t('admin.refresh'))}</button>
        <button id="admin-export-chat" class="pros-btn pros-btn--ghost pros-btn--sm" hidden data-i18n="admin.exportTxt">
          ${esc(t('admin.exportTxt'))}
        </button>
        <button id="admin-export-chat-json" class="pros-btn pros-btn--ghost pros-btn--sm" hidden data-i18n="admin.exportJson">
          ${esc(t('admin.exportJson'))}
        </button>
        <button id="admin-logout" class="pros-btn pros-btn--ghost pros-btn--danger pros-btn--sm" data-i18n="set.logout">${esc(t('set.logout'))}</button>
      </div>
    </section>
  </div>

  <!-- ================= ФУТЕР ================= -->
  <footer class="pros-footer">
    <button data-nav="main" data-i18n="footer.main">${esc(t('footer.main'))}</button>
    <button data-nav="profile" data-i18n="footer.profile">${esc(t('footer.profile'))}</button>
    <button data-nav="chat" data-i18n="footer.chat">${esc(t('footer.chat'))}</button>
    <button data-nav="reviews" data-i18n="footer.reviews">${esc(t('footer.reviews'))}</button>
    <button data-nav="admin" class="is-admin" hidden data-i18n="footer.admin">${esc(t('footer.admin'))}</button>
    <button data-doc="privacy" data-i18n="footer.privacy">${esc(t('footer.privacy'))}</button>
    <button data-doc="help" data-i18n="footer.help">${esc(t('footer.help'))}</button>
    <!-- Переключатель языка: компактный RU | EN в правом углу футера -->
    <span class="pros-lang" id="pros-lang" role="group" data-i18n-aria="footer.lang" aria-label="${esc(t('footer.lang'))}">
      <button type="button" data-lang="ru" class="${I18N.lang() === 'ru' ? 'is-active' : ''}">RU</button>
      <button type="button" data-lang="en" class="${I18N.lang() === 'en' ? 'is-active' : ''}">EN</button>
    </span>
  </footer>

  <!-- Индикатор готовности при свёрнутом окне -->
  <span class="pros-badge" aria-hidden="true"></span>

  <!-- Ручки ресайза -->
  <div class="pros-rz" data-r="n"></div>
  <div class="pros-rz" data-r="s"></div>
  <div class="pros-rz" data-r="e"></div>
  <div class="pros-rz" data-r="w"></div>
  <div class="pros-rz" data-r="ne"></div>
  <div class="pros-rz" data-r="nw"></div>
  <div class="pros-rz" data-r="se"></div>
  <div class="pros-rz" data-r="sw"></div>

  <!-- Модальное окно -->
  <div class="pros-modal" id="pros-modal" hidden>
    <div class="pros-modal__box">
      <header>
        <h3 id="modal-title"></h3>
        <button class="pros-icon" data-act="modal-close">${ICONS.close}</button>
      </header>
      <div class="pros-modal__body" id="modal-body"></div>
    </div>
  </div>
</div>`;
  }

  /* =======================================================================
   * СБОРКА ВИДЖЕТА
   * ===================================================================== */
  async function init() {
    // Глобальный перехват ошибок: виджет никогда не «падает» молча
    // и не ломает работу самого сайта.
    window.addEventListener('error', (e) => {
      console.warn('[Pros] Необработанная ошибка:', e.message);
    });
    window.addEventListener('unhandledrejection', (e) => {
      console.warn('[Pros] Необработанный promise:', e.reason);
    });

    await I18N.init(); // язык интерфейса из storage.local — до построения разметки
    await loadState();
    const css = await loadCss();

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText =
      'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;';
    // Закрытый Shadow DOM: скрипты веб-страницы не получат доступ к разметке
    // и полям виджета (включая API-ключ). Ссылка хранится только в замыкании.
    shadowRoot = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = css;
    shadowRoot.appendChild(style);

    const wrap = document.createElement('div');
    wrap.innerHTML = template();
    shadowRoot.appendChild(wrap.firstElementChild);

    (document.body || document.documentElement).appendChild(host);

    panel = shadowRoot.querySelector('.pros-panel');
    cacheElements();
    bindEvents();
    bindStorageSync();
    applyGeometry();
    renderAll();
    renderHistory();
    renderPhoto();
    syncConditionChips();
    syncImageInputs();
    renderImgSrc();
    syncImgStyleChips();
    setImgStrength(state.image.strength);
    setGenMode(state.genMode);
    // Восстановление панели «Фото»: черновик промта и прошлые результаты
    const imgPromptEl = $('#pros-img-prompt');
    if (imgPromptEl) imgPromptEl.value = state.imgPrompt || '';
    if (Array.isArray(state.imgResults) && state.imgResults.length) {
      renderImageResults(state.imgResults, state.imgResultsBefore);
    }
    if (pendingOpen) {
      pendingOpen = false;
      setVisible(true);
    }

    // Смена языка: мгновенная перерисовка всего интерфейса
    I18N.onChange(() => applyLang());
  }

  function cacheElements() {
    els = {
      prompt: $('#pros-prompt'),
      platform: $('#pros-platform'),
      tone: $('#pros-tone'),
      generate: $('#pros-generate'),
      result: $('#pros-result'),
      resultMsg: $('#result-msg'),
      copy: $('#pros-copy'),
      clear: $('#pros-clear'),
      count: $('#result-count'),
      conditions: $('#gen-conditions'),
      quick: $('#quick-actions'),
      photoInput: $('#photo-input'),
      photoAdd: $('#photo-add'),
      photoStatus: $('#photo-status'),
      photoPreview: $('#photo-preview'),
      photoThumb: $('#photo-thumb'),
      photoRemove: $('#photo-remove'),
      photoHint: $('#photo-hint'),
      mainView: $('.pros-view[data-view="main"]'),
      badge: $('.pros-badge'),
      modal: $('#pros-modal'),
      modalBox: $('#pros-modal .pros-modal__box'),
      modalTitle: $('#modal-title'),
      modalBody: $('#modal-body'),
      setStatus: $('#set-status'),
      header: $('.pros-header'),
      userchip: $('.pros-userchip'),
      handles: $$('.pros-rz')
    };
    els.prompt.value = state.prompt;
    // Первое открытие виджета: подставить анкету, если поле пустое
    applyPromptTemplate();
    if (state.resultHeight > 0) applyResultHeight(state.resultHeight);
  }

  /* ---------- Высота поля результата (ручки сверху и снизу) ---------- */
  function applyResultHeight(px) {
    // Фиксируем высоту: flex: 0 0 auto, чтобы поле не растягивалось
    // автоматически и заданная высота действительно применялась.
    els.result.style.flex = '0 0 auto';
    els.result.style.height = Math.round(px) + 'px';
    state.resultHeight = Math.round(px);
  }

  /* =======================================================================
   * ГЕОМЕТРИЯ
   * ===================================================================== */
  function applyGeometry() {
    // В свёрнутом виде реальная ширина — у капсулы, поэтому меряем её.
    const w = state.collapsed ? panel.offsetWidth || 220 : state.w;
    state.x = clamp(state.x, -w + 90, window.innerWidth - 90);
    state.y = clamp(state.y, 0, window.innerHeight - 48);
    panel.style.transform = `translate3d(${state.x}px, ${state.y}px, 0)`;
    if (!state.collapsed) {
      panel.style.width = state.w + 'px';
      panel.style.height = state.h + 'px';
    }
  }

  /* ---------- Drag & Drop (работает и для свёрнутой капсулы) ---------- */
  function bindDrag() {
    els.header.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      e.preventDefault();
      const start = { x: e.clientX, y: e.clientY, ox: state.x, oy: state.y };
      let moved = false;
      els.header.setPointerCapture(e.pointerId);
      els.header.classList.add('is-dragging');

      const move = (ev) => {
        const dx = ev.clientX - start.x;
        const dy = ev.clientY - start.y;
        // Порог 4px, чтобы обычный клик не считался перетаскиванием
        if (!moved && Math.hypot(dx, dy) < 4) return;
        moved = true;
        state.x = start.ox + dx;
        state.y = start.oy + dy;
        applyGeometry();
      };
      const up = () => {
        els.header.classList.remove('is-dragging');
        els.header.removeEventListener('pointermove', move);
        els.header.removeEventListener('pointerup', up);
        els.header.removeEventListener('pointercancel', up);
        if (moved) {
          savePosition();
        } else if (state.collapsed) {
          // Клик (без перетаскивания) по капсуле — развернуть
          setCollapsed(false);
        }
      };
      els.header.addEventListener('pointermove', move);
      els.header.addEventListener('pointerup', up);
      els.header.addEventListener('pointercancel', up);
    });
  }

  /* ---------- Resize ---------- */
  function bindResize() {
    els.handles.forEach((h) => {
      h.addEventListener('pointerdown', (e) => {
        if (state.collapsed) return;
        e.preventDefault();
        e.stopPropagation();
        const dir = h.dataset.r;
        const s = { x: e.clientX, y: e.clientY, w: state.w, h: state.h, ox: state.x, oy: state.y };
        h.setPointerCapture(e.pointerId);

        const move = (ev) => {
          const dx = ev.clientX - s.x;
          const dy = ev.clientY - s.y;

          if (dir.includes('e')) state.w = clamp(s.w + dx, MIN_W, 1600);
          if (dir.includes('s')) state.h = clamp(s.h + dy, MIN_H, 1400);

          if (dir.includes('w')) {
            const w = clamp(s.w - dx, MIN_W, 1600);
            state.x = s.ox + (s.w - w);
            state.w = w;
          }
          if (dir.includes('n')) {
            const hh = clamp(s.h - dy, MIN_H, 1400);
            state.y = s.oy + (s.h - hh);
            state.h = hh;
          }
          applyGeometry();
        };
        const up = () => {
          h.removeEventListener('pointermove', move);
          h.removeEventListener('pointerup', up);
          savePosition();
        };
        h.addEventListener('pointermove', move);
        h.addEventListener('pointerup', up);
      });
    });
  }

  /* ---------- Ручки изменения высоты поля результата ----------
   * Верхняя полоса: вверх — больше, вниз — меньше.
   * Нижняя полоса: вниз — больше, вверх — меньше.
   * Итоговая высота сохраняется в chrome.storage.local (prosResultHeight).
   * ---------------------------------------------------------------- */
  function bindResultResizers() {
    const top = $('.pros-resizer-top');
    const bottom = $('.pros-resizer-bottom');
    if (!top || !bottom || !els.result) return;

    const bind = (handle, dir) => {
      handle.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();

        const startY = e.clientY;
        const startHeight = els.result.getBoundingClientRect().height;
        const minH = 110; // совпадает с min-height у .pros-result
        const maxH = Math.floor(window.innerHeight * 0.6); // совпадает с max-height: 60vh

        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'ns-resize';

        const move = (ev) => {
          const delta = dir === 'top' ? startY - ev.clientY : ev.clientY - startY;
          applyResultHeight(clamp(startHeight + delta, minH, maxH));
        };
        const up = () => {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          document.body.style.userSelect = '';
          document.body.style.cursor = '';
          // Сохраняем итоговую высоту, чтобы восстановить при следующем открытии
          STORE.set({ prosResultHeight: state.resultHeight });
        };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      });
    };

    bind(top, 'top');
    bind(bottom, 'bottom');
  }

  /* =======================================================================
   * СВЁРТЫВАНИЕ В КАПСУЛУ (состояние НЕ сбрасывается)
   * ===================================================================== */
  function setCollapsed(next) {
    if (state.collapsed === next) return;
    state.collapsed = next;

    if (next) {
      prevSize = { w: state.w, h: state.h };
      panel.style.width = '';
      panel.style.height = '';
      panel.classList.add('is-collapsed');
    } else {
      panel.classList.remove('is-collapsed');
      if (prevSize) {
        state.w = prevSize.w;
        state.h = prevSize.h;
        prevSize = null;
      }
    }
    applyGeometry();
    syncChatPolling();
  }

  function showBadge(on) {
    els.badge.classList.toggle('is-on', on);
  }

  /* =======================================================================
   * ВИДИМОСТЬ / ТЕМЫ / ВИДЫ
   * ===================================================================== */
  function setVisible(on) {
    state.visible = on;
    panel.classList.toggle('is-hidden', !on);
    // Индикатор готовности: гасим бейдж и системное уведомление
    if (on) {
      showBadge(false);
      try {
        chrome.runtime.sendMessage({ type: 'PROS_NOTIFY_CLEAR' });
      } catch {
        /* service worker может быть не готов — не критично */
      }
    }
    syncChatPolling();
  }

  function setTheme(theme) {
    state.theme = theme;
    panel.dataset.theme = theme;
    STORE.set({ prosTheme: theme });
  }

  /* =======================================================================
   * ПЕРЕКЛЮЧЕНИЕ ЯЗЫКА: мгновенная перерисовка без перезагрузки страницы.
   * Статика — через data-i18n атрибуты (I18N.applyI18n), динамические
   * списки (select'ы, чипы) и состояния — перерисовкой соответствующих
   * рендеров.
   * ===================================================================== */
  function applyLang() {
    if (!panel) return;
    I18N.applyI18n(panel);

    // Кнопки RU | EN в футере
    $('#pros-lang')?.querySelectorAll('[data-lang]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.lang === I18N.lang());
    });

    // Селекты: перестроить опции с новыми метками, сохранив выбор
    const rebuildSelect = (sel, list, labelFn) => {
      if (!sel) return;
      const cur = sel.value;
      sel.innerHTML = list
        .map((v) => {
          const key = Array.isArray(v) ? v[0] : v && typeof v === 'object' ? v.key : v;
          return `<option value="${key}"${key === cur ? ' selected' : ''}>${esc(labelFn(key))}</option>`;
        })
        .join('');
    };
    rebuildSelect(els.platform, PLATFORMS, platformLabel);
    rebuildSelect(els.tone, TONES, toneLabel);
    rebuildSelect($('#img-preset'), IMG_PRESETS, imgPresetLabel);

    // Чипы доп. условий и пресетов фото — только метки
    $('#gen-conditions')?.querySelectorAll('[data-cond]').forEach((chip) => {
      chip.textContent = t(`cond.${chip.dataset.cond}`);
    });
    $('#img-style-presets')?.querySelectorAll('[data-img-style]').forEach((chip) => {
      chip.textContent = imgStyleLabel(chip.dataset.imgStyle);
    });

    // Динамические состояния, зависящие от языка.
    // Несохранённый ввод в форме настроек ИИ не затираем при смене языка.
    const active = panel.getRootNode().activeElement;
    const editingSettings = Boolean(
      active && active.closest?.('.pros-view[data-view="settings"]')
    );
    const keepSettings = state.view === 'settings' && (settingsDirty || editingSettings);
    suppressSettingsFill = keepSettings;
    try {
      renderAll();
    } finally {
      suppressSettingsFill = false;
    }
    if (state.view === 'profile') renderProfile();
    renderHistory();
    if (Array.isArray(state.imgResults) && state.imgResults.length) {
      renderImageResults(state.imgResults, state.imgResultsBefore);
    }
    syncCount();
    setVisionNotice(Boolean($('#pros-vision-notice') && !$('#pros-vision-notice').hidden));
    if (state.loading) {
      // Кнопки во время генерации: вернуть локализованные подписи
      setLoading(true);
      setImgLoading(true);
    }
    // Анкета поля ввода: заменить нетронутый шаблон на шаблон нового языка
    if (els.prompt && isPromptUntouched(els.prompt.value)) applyPromptTemplate();

    // Подпись кошелька на экране «Поддержать автора»
    const walletLabelEl = $('#wallet-label');
    if (walletLabelEl) walletLabelEl.textContent = `${walletBrand()} · ${walletLabel()}`;

    // Плейсхолдер поля API-ключа (если форма настроек не перерисовывалась)
    const keyInput = $('#set-api-key');
    if (keyInput && keepSettings) {
      keyInput.placeholder = storedApiKey ? t('set.keyStored') : 'sk-...';
    }

    // Открытая модалка (документ / донат / оценка) — перерисовать на новом языке
    rerenderModal();
  }

  function setView(view) {
    // Защита: админ-панель только для роли admin
    if (view === 'admin' && state.user?.role !== 'admin') view = 'main';
    // Защита: без входа доступен только экран логина
    if (!state.user && view !== 'login') view = 'login';

    state.view = view;
    panel.dataset.view = view;
    $$('.pros-view').forEach((v) => {
      v.hidden = v.dataset.view !== view;
    });
    panel.querySelector('[data-act="settings"]').classList.toggle('is-active', view === 'settings');
    $$('.pros-footer [data-nav]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.nav === view);
    });

    if (view === 'settings' && !suppressSettingsFill) fillSettingsForm();
    if (view === 'admin') loadAdminData();
    if (view === 'profile') renderProfile();
    if (view === 'chat') loadChatThread();
    syncChatPolling();
  }

  /** Отрисовка экрана «Профиль» (общий для пользователя и администратора). */
  function renderProfile() {
    const u = state.user;
    if (!u) return;
    const isAdmin = u.role === 'admin';

    $('#profile-name').textContent = u.name;
    $('#profile-uid').textContent = isAdmin ? t('profile.serviceAccess') : u.userId;
    $('#profile-name-2').textContent = u.name;
    $('#profile-uid-2').textContent = isAdmin ? 'ADMIN' : u.userId;

    const roleEl = $('#profile-role');
    roleEl.textContent = isAdmin
      ? t('profile.role.admin')
      : u.hasDonated
        ? t('profile.role.donor')
        : t('profile.role.user');
    roleEl.classList.toggle('pros-badge-gold', isAdmin || !!u.hasDonated);

    const emailRow = $('#profile-email-row');
    emailRow.hidden = isAdmin || !u.email;
    $('#profile-email').textContent = u.email || '—';

    $('#profile-status').textContent = isAdmin
      ? t('profile.status.admin')
      : u.hasDonated
        ? t('profile.status.donor')
        : t('profile.status.user');

    const dateRow = $('#profile-date-row');
    if (u.createdAt && !isAdmin) {
      dateRow.hidden = false;
      const d = new Date(u.createdAt);
      const locale = I18N.lang() === 'en' ? 'en-US' : 'ru-RU';
      $('#profile-date').textContent = isNaN(d)
        ? String(u.createdAt)
        : d.toLocaleDateString(locale, { day: '2-digit', month: 'long', year: 'numeric' });
    } else {
      dateRow.hidden = true;
    }

    // Админу не нужны настройки ИИ, удаление учётной записи и подсказка по настройке
    $('#profile-settings').hidden = isAdmin;
    $('#profile-delete').hidden = isAdmin;
    $('#profile-ai-help').hidden = isAdmin;
    // Кнопки «Помочь автору» и «Оценить расширение» админу не показываем
    $$('[data-act="donate"], [data-act="rate"]').forEach((b) => (b.hidden = isAdmin));
    // Админу не нужен личный чат — у него есть раздел «Обращения» в админ-панели
    $$('[data-goto-chat]').forEach((b) => (b.hidden = isAdmin));
    $('#profile-msg').hidden = true;
  }

  /** Полная отрисовка состояний, зависящих от авторизации. */
  function renderAll() {
    const isAdmin = state.user?.role === 'admin';
    const logged = !!state.user;

    // Чип пользователя в шапке
    els.userchip.hidden = !logged;
    if (logged) {
      els.userchip.textContent = isAdmin
        ? t('profile.role.admin')
        : `${state.user.name} · ${state.user.userId}`;
      els.userchip.classList.toggle('is-admin', isAdmin);
      els.userchip.title = t('profile.openProfile');
    }

    // Кнопка настроек доступна только обычному пользователю
    panel.querySelector('[data-act="settings"]').hidden = !logged || isAdmin;
    // Подсказка по настройке ИИ: админу скрыта; пользователю —
    // только пока ИИ-агент не настроен (см. syncAiHelpVisibility).
    $('#settings-ai-help').hidden = isAdmin || isAgentConfigured();

    // Футер: админу не нужны «Оценить» и личный чат
    panel.querySelector('.pros-footer [data-nav="admin"]').hidden = !isAdmin;
    panel.querySelector('.pros-footer [data-nav="reviews"]').hidden = isAdmin;
    panel.querySelector('.pros-footer [data-nav="chat"]').hidden = isAdmin;
    panel.querySelector('.pros-footer [data-nav="profile"]').hidden = !logged;

    // Кнопки «Помочь автору» и «Оценить расширение» (Генерация и Профиль):
    // администратору полностью скрываем
    $$('[data-act="donate"], [data-act="rate"]').forEach((b) => {
      b.hidden = isAdmin;
    });

    // Экран входа: быстрый вход под прошлым именем или обычная форма
    const hasLast = !logged && !!state.lastUser;
    $('#login-quick-box').hidden = !hasLast;
    $('#login-user-box').hidden = logged || hasLast;
    $('#login-admin-box').hidden = logged;
    $('#premium-toggle').hidden = logged;
    $('#premium-toggle').classList.remove('is-active');
    if (hasLast) {
      $('#quick-login-label').textContent = t('login.continueAs', { name: state.lastUser.name });
    }

    // Инфо об аккаунте в настройках
    const info = $('#account-info');
    if (info) {
      info.textContent = logged
        ? `${state.user.name} · ${state.user.userId}${
            state.user.email ? ' · ' + state.user.email : ''
          }${state.user.hasDonated ? ' 💎' : ''}`
        : '';
    }

    renderResult();

    // Сохраняем текущий экран, если он разрешён для новой роли
    const allowed = isAdmin
      ? ['admin', 'main', 'profile', 'chat']
      : ['main', 'settings', 'reviews', 'donate', 'profile', 'chat'];
    const target = logged
      ? allowed.includes(state.view)
        ? state.view
        : isAdmin
          ? 'admin'
          : 'main'
      : 'login';
    setView(target);
  }

  /* =======================================================================
   * АВТОРИЗАЦИЯ / РЕГИСТРАЦИЯ
   * Сессия хранится в chrome.storage.local (prosUser) и синхронизируется
   * между всеми вкладками через storage.onChanged (см. bindStorageSync).
   * ===================================================================== */
  async function loginUser() {
    const name = $('#login-name').value.trim();
    const email = $('#login-email').value.trim();
    const statusEl = $('#login-status');
    const btn = $('#login-btn');

    if (name.length < 2) {
      statusEl.hidden = false;
      statusEl.className = 'pros-status is-error';
      statusEl.textContent = t('login.errName');
      $('#login-name').focus();
      return;
    }

    setBtnLoading(btn, true);
    statusEl.hidden = true;

    const res = await send('PROS_AUTH', { role: 'user', name, email });
    setBtnLoading(btn, false);

    if (res?.ok) {
      state.user = res.user;
      // Постоянная сессия: другие вкладки/сайты подхватят её автоматически
      STORE.set({ prosUser: state.user });
      // Запоминаем для быстрого входа на следующем запуске
      state.lastUser = { userId: res.user.userId, name: res.user.name };
      STORE.set({ prosLastUser: state.lastUser });
      renderAll();
    } else {
      statusEl.hidden = false;
      statusEl.className = 'pros-status is-error';
      statusEl.textContent = res?.error || t('login.errFail');
    }
  }

  /** Быстрый вход под прошлым именем (кнопка «Продолжить»). */
  async function quickLogin() {
    if (!state.lastUser) return;
    const btn = $('#quick-login-btn');
    setBtnLoading(btn, true);

    const res = await send('PROS_AUTH', { role: 'user', name: state.lastUser.name });
    setBtnLoading(btn, false);

    if (res?.ok) {
      state.user = res.user;
      STORE.set({ prosUser: state.user });
      state.lastUser = { userId: res.user.userId, name: res.user.name };
      STORE.set({ prosLastUser: state.lastUser });
      renderAll();
    }
  }

  async function loginAdmin() {
    const passInput = $('#login-admin-pass');
    const pass = passInput.value;
    const statusEl = $('#login-admin-status');
    const btn = $('#login-admin-btn');
    setBtnLoading(btn, true);
    statusEl.hidden = true;

    let res;
    try {
      res = await send('PROS_AUTH', { role: 'admin', adminPassword: pass });
    } finally {
      // Пароль не оставляем в поле после попытки входа
      passInput.value = '';
      setBtnLoading(btn, false);
    }

    if (res?.ok) {
      state.user = res.user;
      // Токен админ-сессии хранится в chrome.storage.session (через background)
      // и восстанавливается после F5 запросом PROS_ADMIN_CHECK.
      state.adminToken = res.adminToken || null;
      STORE.set({ prosUser: state.user });
      renderAll();
    } else {
      statusEl.hidden = false;
      statusEl.className = 'pros-status is-error';
      statusEl.textContent = res?.error || t('login.errFail');
    }
  }

  function logout() {
    const wasAdmin = state.user?.role === 'admin' || !!state.adminToken;
    state.user = null;
    state.adminToken = null;
    if (wasAdmin) send('PROS_ADMIN_LOGOUT').catch(() => {});
    STORE.remove(['prosUser', 'prosAdminToken']);
    // (prosAdminToken чистим и на случай, если он остался от старых версий)
    renderAll();
  }

  /** Полное удаление собственной учётной записи (профиль → «Удалить»). */
  async function deleteAccount() {
    if (!state.user || state.user.role === 'admin') return;
    const msg = $('#profile-msg');
    const ok = confirm(
      t('profile.deleteConfirm', { name: state.user.name, id: state.user.userId })
    );
    if (!ok) return;

    const res = await send('PROS_DELETE_ACCOUNT', { userId: state.user.userId });
    if (res?.ok) {
      state.user = null;
      state.lastUser = null;
      STORE.remove(['prosUser', 'prosLastUser']);
      renderAll();
    } else {
      setStatus(msg, res?.error || t('profile.deleteErr'), 'error');
    }
  }

  /* =======================================================================
   * ГЕНЕРАЦИЯ ТЕКСТА
   * ===================================================================== */
  let currentRequestId = null; // активный запрос ИИ (для кнопки «Остановить»)
  let genStatusTimer = null;

  /** Плавный статус во время генерации + кнопка «Остановить». */
  function setGenStatus(on) {
    const bar = $('#gen-bar');
    if (!bar) return;
    bar.hidden = !on;
    clearInterval(genStatusTimer);
    if (on) {
      let i = 0;
      $('#gen-status').textContent = t('gen.stage0');
      genStatusTimer = setInterval(() => {
        i = Math.min(i + 1, 3);
        $('#gen-status').textContent = t(`gen.stage${i}`);
      }, 4000);
    }
  }

  /** Остановить текущий запрос ИИ (AbortController в background). */
  async function stopGeneration() {
    if (!currentRequestId) return;
    await send('PROS_GENERATE_CANCEL', { requestId: currentRequestId });
    setGenStatus(false);
  }

  /* Флаг активной генерации в storage.local: если SW перезапустится
     посреди запроса, он сбросит его при пробуждении (см. background.js),
     а виджет при следующем открытии не застрянет в «Генерирую…». */
  function setGenFlag(on) {
    STORE.set({ prosGenActive: !!on });
  }

  function setLoading(on) {
    state.loading = on;
    setGenFlag(on);
    els.generate.classList.toggle('is-loading', on);
    els.generate.disabled = on;
    els.generate.querySelector('.pros-btn__label').textContent = on
      ? t('btn.generating')
      : t('btn.generate');
    // Мягкая индикация процесса на свёрнутой капсуле
    panel.classList.toggle('is-working', on);
    setGenStatus(on);
    // Во время генерации панель постобработки скрыта
    updateResultControls();
  }

  /* =======================================================================
   * ФОТО-РЕФЕРЕНС
   * Тяжёлые изображения (в т.ч. > 1 МБ и больших разрешений) декодируются
   * через createImageBitmap и быстро сжимаются на canvas до 896px
   * по длинной стороне в JPEG (0.78) с белой подложкой — так модель
   * читает мелкий текст и детали товара. Фото меньше 896px
   * не увеличиваются. Лёгкие — тоже нормализуются в
   * data:image/jpeg;base64,..., чтобы их прочитала любая LLM.
   * ===================================================================== */
  const PHOTO_MAX_SIDE = 896;
  const PHOTO_JPEG_QUALITY = 0.78;
  /* Исходное фото для img2img сжимается крупнее — до 1024 px */
  const IMG_SRC_MAX_SIDE = 1024;

  function setPhotoStatus(text) {
    if (!els.photoStatus) return;
    if (text) {
      els.photoStatus.hidden = false;
      els.photoStatus.textContent = text;
    } else {
      els.photoStatus.hidden = true;
    }
  }

  function renderPhoto() {
    if (!els.photoPreview) return;
    const has = !!state.photo;
    els.photoPreview.hidden = !has;
    if (els.photoHint) els.photoHint.hidden = has;
    if (has) els.photoThumb.src = state.photo;
    else els.photoThumb.removeAttribute('src');
    if (els.photoAdd) els.photoAdd.disabled = state.photoBusy;
  }

  function clearPhoto() {
    if (state.photoBusy) return;
    state.photo = null;
    setPhotoStatus('');
    renderPhoto();
  }

  async function fileToJpegDataUrl(file, maxSide = PHOTO_MAX_SIDE, quality = PHOTO_JPEG_QUALITY) {
    let source = null;
    let objectUrl = '';
    try {
      if (typeof createImageBitmap === 'function') {
        try {
          source = await createImageBitmap(file);
        } catch {
          source = null;
        }
      }
      if (!source) {
        objectUrl = URL.createObjectURL(file);
        source = await new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error(t('photo.errLoad')));
          img.src = objectUrl;
        });
      }

      const sw = source.width || source.naturalWidth || 0;
      const sh = source.height || source.naturalHeight || 0;
      if (!sw || !sh) throw new Error(t('photo.errInvalid'));

      const scale = Math.min(1, maxSide / Math.max(sw, sh));
      const w = Math.max(1, Math.round(sw * scale));
      const h = Math.max(1, Math.round(sh * scale));

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error(t('photo.errCanvas'));

      // JPEG не поддерживает прозрачность — подложим белый фон
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(source, 0, 0, w, h);

      return canvas.toDataURL('image/jpeg', quality);
    } finally {
      try {
        source?.close?.();
      } catch {
        /* ignore */
      }
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  }

  async function handlePhotoFile(file) {
    if (!file) return;
    const isImage =
      (file.type && file.type.startsWith('image/')) ||
      /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif|svg)$/i.test(file.name || '');
    if (!isImage) {
      setPhotoStatus(t('photo.errType'));
      return;
    }
    if (state.photoBusy) return;

    state.photoBusy = true;
    setPhotoStatus(t('photo.processing'));
    renderPhoto();

    try {
      state.photo = await fileToJpegDataUrl(file);
      setPhotoStatus('');
    } catch (err) {
      console.warn('[Pros] Не удалось обработать фото:', err);
      setPhotoStatus(t('img.srcErrLoad'));
    } finally {
      state.photoBusy = false;
      renderPhoto();
    }
  }

  async function generate() {
    const prompt = els.prompt.value.trim();
    state.prompt = els.prompt.value;
    saveDraft();

    if (state.photoBusy) {
      showResultMsg(t('gen.errWaitPhoto'));
      return;
    }
    if (!prompt && !state.photo) {
      showResultMsg(t('gen.errEmpty'));
      return;
    }
    if (state.loading) return;

    // Умная подсказка при первом запуске: ИИ ещё не настроен — не шлём пустой запрос
    if (!(await isAiConfiguredSaved())) {
      showSetupHint(els.resultMsg, 'pros-result-msg');
      return;
    }

    setLoading(true);
    state.result = '';
    els.result.value = '';
    els.result.classList.remove('is-error');
    hideResultMsg();
    setVisionNotice(false); // плашка скрывается при каждом новом запуске
    // Счётчик от прошлой генерации не должен висеть, пока нового текста ещё нет
    hideCount();
    updateResultControls();

    currentRequestId = `gen-${safeUuid()}`;

    try {
      const res = await send('PROS_GENERATE', {
        prompt,
        platform: els.platform.value,
        tone: els.tone.value,
        requestId: currentRequestId,
        image: state.photo || '',
        instructions: getSelectedConditionInstructions(),
        lang: I18N.lang()
      });

      if (res?.ok) {
        state.result = res.text;
        renderResult();
        // Background сработал фолбэк (модель без vision) — сообщаем честно
        setVisionNotice(Boolean(res.visionFallback));
        saveDraft();
        pushHistory({
          prompt: (prompt || (state.photo ? t('gen.historyPhoto') : '')).slice(0, 120),
          platform: els.platform.value,
          tone: els.tone.value,
          text: res.text
        });
        if (state.collapsed) {
          showBadge(true);
          send('PROS_NOTIFY', {
            message: t('notify.ready')
          });
        }
      } else {
        showResultMsg(res?.error || t('gen.errUnknown'));
      }
    } catch (err) {
      showResultMsg(String(err?.message || err));
    } finally {
      currentRequestId = null;
      setLoading(false);
    }
  }

  /* =======================================================================
   * ГЕНЕРАЦИЯ ИЗОБРАЖЕНИЙ (вкладка «Фото»)
   * Один запрос на генерацию, никаких авто-повторов при ошибке:
   * ошибка показывается пользователю как есть.
   * ===================================================================== */

  /** Переключение вкладок «Текст / Фото». */
  function setGenMode(mode) {
    state.genMode = mode === 'photo' ? 'photo' : 'text';
    const tabs = $('#gen-tabs');
    if (tabs) {
      tabs.querySelectorAll('button').forEach((b) => {
        const on = b.dataset.gmode === state.genMode;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
    }
    const textPanel = $('#pros-text-panel');
    const imgPanel = $('#pros-image-panel');
    if (textPanel) textPanel.hidden = state.genMode !== 'text';
    if (imgPanel) imgPanel.hidden = state.genMode !== 'photo';
  }

  /* ---------- Размер и единицы ---------- */
  function round2(v) {
    return Math.round(v * 100) / 100;
  }

  /** px → значение в текущих единицах отображения. */
  function imagePxToUnit(px) {
    return state.image.unit === 'mm' ? px / PX_PER_MM : px;
  }

  /** значение в текущих единицах → px (state.image.w/h всегда в px). */
  function imageUnitToPx(v) {
    return state.image.unit === 'mm' ? v * PX_PER_MM : v;
  }

  /** Синхронизация всех элементов панели фото с state.image. */
  function syncImageInputs() {
    const w = $('#img-w');
    const h = $('#img-h');
    if (w) w.value = String(round2(imagePxToUnit(state.image.w)));
    if (h) h.value = String(round2(imagePxToUnit(state.image.h)));
    const preset = $('#img-preset');
    if (preset) preset.value = state.image.preset;
    const unit = $('#img-unit');
    if (unit) {
      unit.querySelectorAll('button').forEach((b) =>
        b.classList.toggle('is-active', b.dataset.u === state.image.unit)
      );
    }
    const count = $('#img-count');
    if (count) {
      count.querySelectorAll('button').forEach((b) =>
        b.classList.toggle('is-active', Number(b.dataset.n) === state.image.count)
      );
    }
  }

  /** Выбор пресета: подставить его размеры (если пресет не «Свой размер»). */
  function onImagePresetChange() {
    const sel = $('#img-preset');
    if (!sel) return;
    const p = IMG_PRESETS.find((x) => x.key === sel.value);
    if (!p) return;
    state.image.preset = p.key;
    if (p.key !== 'custom' && p.w) {
      state.image.w = p.w;
      state.image.h = p.h;
    }
    syncImageInputs();
  }

  /** Ручной ввод размера: пересчитать px и обновить пресет. */
  function onImageSizeInput() {
    const wEl = $('#img-w');
    const hEl = $('#img-h');
    if (!wEl || !hEl) return;
    const w = Number(wEl.value);
    const h = Number(hEl.value);
    if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) return;
    state.image.w = imageUnitToPx(w);
    state.image.h = imageUnitToPx(h);
    // Если размер совпал с одним из пресетов — отметить его, иначе «Свой размер»
    const match = IMG_PRESETS.find(
      (p) => p.w && Math.abs(p.w - state.image.w) < 1 && Math.abs(p.h - state.image.h) < 1
    );
    state.image.preset = match ? match.key : 'custom';
    const sel = $('#img-preset');
    if (sel) sel.value = state.image.preset;
  }

  /** Смена единиц px/мм с живым пересчётом отображаемых значений. */
  function setImageUnit(u) {
    if (u !== 'px' && u !== 'mm') return;
    if (u === state.image.unit) return;
    state.image.unit = u;
    syncImageInputs();
  }

  function setImageCount(n) {
    state.image.count = clamp(Math.round(n) || 1, 1, 4);
    syncImageInputs();
  }

  /* ---------- Исходное фото (img2img) ---------- */
  function setImgSrcStatus(text) {
    const el = $('#img-src-status');
    if (!el) return;
    if (text) {
      el.hidden = false;
      el.textContent = text;
    } else {
      el.hidden = true;
    }
  }

  function renderImgSrc() {
    const preview = $('#img-src-preview');
    const thumb = $('#img-src-thumb');
    const hint = $('#img-src-hint');
    const add = $('#img-src-add');
    const has = !!state.image.srcPhoto;
    if (preview) preview.hidden = !has;
    if (hint) hint.hidden = has;
    if (thumb && has) thumb.src = state.image.srcPhoto;
    else if (thumb) thumb.removeAttribute('src');
    if (add) add.disabled = state.image.srcBusy;
    // Ползунок «Сила изменений» виден только при прикреплённом фото
    const wrap = $('#img-strength-wrap');
    if (wrap) wrap.hidden = !has;
  }

  function clearImgSrc() {
    if (state.image.srcBusy) return;
    state.image.srcPhoto = null;
    setImgSrcStatus('');
    renderImgSrc();
  }

  async function handleImgSrcFile(file) {
    if (!file) return;
    const isImage =
      (file.type && file.type.startsWith('image/')) ||
      /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif|svg)$/i.test(file.name || '');
    if (!isImage) {
      setImgSrcStatus(t('img.srcErrType'));
      return;
    }
    if (state.image.srcBusy) return;
    state.image.srcBusy = true;
    setImgSrcStatus(t('photo.processing'));
    renderImgSrc();
    try {
      // Сжатие в JPEG с белой подложкой: до 1024 px по длинной стороне
      state.image.srcPhoto = await fileToJpegDataUrl(file, IMG_SRC_MAX_SIDE, PHOTO_JPEG_QUALITY);
      setImgSrcStatus('');
    } catch (err) {
      console.warn('[Pros] Не удалось обработать исходное фото:', err);
      setImgSrcStatus(t('img.srcErrLoad'));
    } finally {
      state.image.srcBusy = false;
      renderImgSrc();
    }
  }

  /* ---------- Пресеты-модификаторы (toggle, поле ввода не трогаем) ---------- */
  /** Отметить активный чип пресета (один активный или ни одного). */
  function syncImgStyleChips() {
    const wrap = $('#img-style-presets');
    if (!wrap) return;
    wrap.querySelectorAll('[data-img-style]').forEach((chip) => {
      const on = chip.dataset.imgStyle === state.imgStyle;
      chip.classList.toggle('is-active', on);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  /** Клик по чипу: повторный клик снимает выбор, другой переключает на себя. */
  function toggleImgStylePreset(key) {
    if (!IMG_STYLE_PRESETS.some((x) => x.key === key)) return;
    state.imgStyle = state.imgStyle === key ? null : key;
    syncImgStyleChips();
  }

  /** Итоговый промпт: пресет + уточнение пользователя (если есть). */
  function buildImgPrompt(userText) {
    const p = IMG_STYLE_PRESETS.find((x) => x.key === state.imgStyle);
    const text = String(userText || '').trim();
    if (!p) return text;
    return text ? `${p.prompt}. Additional user instructions: ${text}` : p.prompt;
  }

  /* ---------- Сила изменений ---------- */
  function setImgStrength(v) {
    const num = clamp(Number(v) || IMG_STRENGTH_DEFAULT, 0.15, 0.75);
    state.image.strength = num;
    const val = $('#img-strength-val');
    if (val) val.textContent = num.toFixed(2);
    const slider = $('#img-strength');
    if (slider) slider.value = String(num);
  }

  /* ---------- Индикация и сообщения ---------- */
  function setImgLoading(on) {
    const btn = $('#pros-img-generate');
    if (btn) {
      btn.classList.toggle('is-loading', on);
      btn.disabled = on;
      btn.querySelector('.pros-btn__label').textContent = on
        ? t('img.drawing')
        : t('img.generate');
    }
    const stop = $('#img-stop');
    if (stop) stop.hidden = !on;
    panel.classList.toggle('is-working', on);
    setGenFlag(on);
  }

  function showImgMsg(text, type) {
    const el = $('#img-msg');
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || '';
    el.className = 'pros-status' + (type ? ` is-${type}` : '');
  }

  /* ---------- Генерация ---------- */
  async function generateImage() {
    if (state.loading) return;
    const userText = ($('#pros-img-prompt')?.value || '').trim();
    // Пресет-модификатор даёт системный промпт даже при пустом поле ввода
    const prompt = buildImgPrompt(userText);
    if (!prompt) {
      showImgMsg(t('img.errEmpty'), 'error');
      return;
    }
    const w = Math.round(state.image.w);
    const h = Math.round(state.image.h);
    if (!(w >= 64 && h >= 64 && w <= 4096 && h <= 4096)) {
      showImgMsg(t('img.errSize'), 'error');
      return;
    }

    // Умная подсказка при первом запуске: ИИ ещё не настроен — не шлём пустой запрос
    if (!(await isAiConfiguredSaved())) {
      showSetupHint($('#img-msg'));
      return;
    }

    showImgMsg('');
    // Промт сохраняем сразу: переживёт перезагрузку, даже если запрос упадёт
    state.imgPrompt = prompt;
    saveImgPrompt();
    state.loading = true;
    setImgLoading(true);
    currentRequestId = `img-${safeUuid()}`;

    try {
      // Ровно один запрос; при ошибке никаких повторов — показываем её пользователю.
      // Прикреплённое фото (img2img) и сила изменений передаются в background.
      const res = await send('PROS_GENERATE_IMAGE', {
        prompt,
        width: w,
        height: h,
        count: state.image.count,
        image: state.image.srcPhoto || '',
        strength: state.image.strength,
        requestId: currentRequestId,
        lang: I18N.lang()
      });
      if (res?.ok && Array.isArray(res.images) && res.images.length) {
        state.imgResults = res.images;
        // «До» для слайдера «До/После»: исходное фото (если было) и режим ответа
        state.imgResultsBefore = res.mode === 'img2img' ? state.image.srcPhoto || '' : '';
        STORE.set({
          prosImgResults: res.images,
          prosImgResultsBefore: state.imgResultsBefore
        });
        renderImageResults(res.images, state.imgResultsBefore);
        const n = res.images.length;
        const word = n === 1 ? t('img.word1') : n < 5 ? t('img.word2') : t('img.wordN');
        showImgMsg(t('img.ready', { n, word }), 'ok');
      } else {
        showImgMsg(res?.error || t('img.errGen'), 'error');
      }
    } catch (err) {
      showImgMsg(String(err?.message || err), 'error');
    } finally {
      currentRequestId = null;
      state.loading = false;
      setImgLoading(false);
    }
  }

  /* ---------- Результаты и скачивание ---------- */
  function renderImageResults(images, before) {
    const wrap = $('#pros-img-result');
    if (!wrap) return;
    wrap.innerHTML = images
      .map((src, i) => {
        const beforeSrc = String(before || '');
        const compare =
          beforeSrc &&
          `
        <div class="pros-img-compare" data-compare>
          <img class="pros-img-compare__after" src="${esc(src)}" alt="${esc(t('img.altAfter'))}">
          <img class="pros-img-compare__before" src="${esc(beforeSrc)}" alt="${esc(t('img.altBefore'))}">
          <input type="range" class="pros-img-compare__range" min="0" max="100" value="50"
                 aria-label="${esc(t('img.compareAria'))}">
        </div>`;
        const insertBtn = `<button type="button" class="pros-btn pros-btn--ghost pros-btn--sm" data-img-insert="${i}">${esc(t('img.insert'))}</button>`;
        return `
      <div class="pros-img-card">
        ${compare || `<img src="${esc(src)}" alt="${esc(t('img.altGen', { n: i + 1 }))}">`}
        <div class="pros-img-card__actions">
          <button type="button" class="pros-btn pros-btn--ghost pros-btn--sm" data-img-dl="png" data-idx="${i}">PNG</button>
          <button type="button" class="pros-btn pros-btn--ghost pros-btn--sm" data-img-dl="jpeg" data-idx="${i}">JPEG</button>
        </div>
        ${insertBtn || ''}
      </div>`;
      })
      .join('');
  }

  function loadImageEl(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(t('photo.errLoad')));
      img.src = src;
    });
  }

  /**
   * Скачивание через невидимый <canvas>: картинка грузится в Image,
   * отрисовывается на canvas и сохраняется через toDataURL.
   * Для JPEG фон заливается белым — прозрачные области не становятся чёрными.
   */
  async function downloadGeneratedImage(btn) {
    const i = Number(btn.dataset.idx);
    const format = btn.dataset.imgDl === 'jpeg' ? 'jpeg' : 'png';
    const card = btn.closest('.pros-img-card');
    const img = card ? card.querySelector('img') : null;
    const src = img ? img.getAttribute('src') : '';
    if (!src) return;
    try {
      const el = await loadImageEl(src);
      const canvas = document.createElement('canvas');
      canvas.width = el.naturalWidth || el.width;
      canvas.height = el.naturalHeight || el.height;
      const ctx = canvas.getContext('2d');
      if (format === 'jpeg') {
        // JPEG не поддерживает прозрачность — белая подложка
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(el, 0, 0);
      const dataUrl =
        format === 'jpeg' ? canvas.toDataURL('image/jpeg', 0.92) : canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `pros-image-${Date.now()}-${i + 1}.${format === 'jpeg' ? 'jpg' : 'png'}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      showImgMsg(t('img.dlErr', { msg: err?.message || err }), 'error');
    }
  }

  /** Слайдер «До/После»: сдвиг ползунка меняет ширину видимой части «До». */
  function updateImgCompare(input) {
    const box = input.closest('[data-compare]');
    if (!box) return;
    const v = clamp(Number(input.value) || 0, 0, 100);
    box.style.setProperty('--cmp', v + '%');
  }

  /** data:URL → Blob (для передачи в File). */
  async function dataUrlToBlob(dataUrl) {
    const res = await fetch(dataUrl);
    return res.blob();
  }

  /**
   * «Вставить в объявление»: находим на странице первый видимый input[type=file]
   * (для фото) и передаём в него итоговый File через DataTransfer с событиями
   * change и input. Ищем только в светлом DOM — инпуты виджета внутри
   * закрытого Shadow DOM сюда не попадают.
   */
  /**
   * Поиск инпута загрузки фото на странице.
   * 1) Видимый input[type=file] с accept на изображения (или пустым accept).
   * 2) Фолбэк: любой подходящий input[type=file] вне виджета, даже скрытый
   *    (display:none / opacity:0) — на Авито, Юле и др. кнопка загрузки
   *    является <label>, а сам инпут спрятан.
   */
  function findUploadInput() {
    const candidates = [...document.querySelectorAll('input[type="file"]')].filter((el) => {
      if (el.disabled || el.closest('#pros-widget-host')) return false;
      const acc = (el.getAttribute('accept') || '').toLowerCase();
      if (acc && !acc.includes('image') && !acc.includes('*/*')) return false;
      return true;
    });
    const visible = candidates.find((el) => {
      const rect = el.getBoundingClientRect();
      const view = el.ownerDocument?.defaultView || window;
      const style = view.getComputedStyle(el);
      return (
        (rect.width > 0 || rect.height > 0) &&
        style.display !== 'none' &&
        style.visibility !== 'hidden'
      );
    });
    if (visible) return visible;
    // Скрытые инпуты: предпочитаем явно «картиночные» (accept с image)
    return (
      candidates.find((el) => {
        const acc = (el.getAttribute('accept') || '').toLowerCase();
        return acc.includes('image');
      }) ||
      candidates[0] ||
      null
    );
  }

  async function insertGeneratedImage(btn) {
    const i = Number(btn.dataset.imgInsert);
    const card = btn.closest('.pros-img-card');
    const img = card ? card.querySelector('.pros-img-compare__after, img') : null;
    const src = img ? img.getAttribute('src') : '';
    if (!src) return;
    try {
      const target = findUploadInput();
      if (!target) {
        showImgMsg(t('img.insertNoInput'), 'error');
        return;
      }
      const blob = await dataUrlToBlob(src);
      const ext = blob.type === 'image/jpeg' ? 'jpg' : 'png';
      const file = new File([blob], `pros-image-${Date.now()}-${i + 1}.${ext}`, {
        type: blob.type || 'image/png'
      });
      const dt = new DataTransfer();
      dt.items.add(file);
      target.files = dt.files;
      target.dispatchEvent(new Event('input', { bubbles: true }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
      showImgMsg(t('img.inserted'), 'ok');
    } catch (err) {
      showImgMsg(t('img.insertErr', { msg: err?.message || err }), 'error');
    }
  }

  /* ---------- Доп. условия генерации (чипы) ---------- */
  function syncConditionChips() {
    if (!els.conditions) return;
    const active = new Set(state.conditions || []);
    els.conditions.querySelectorAll('[data-cond]').forEach((chip) => {
      const on = active.has(chip.dataset.cond);
      chip.classList.toggle('is-active', on);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function toggleCondition(key) {
    if (!key || !GEN_CONDITION_KEYS.has(key)) return;
    const active = new Set(state.conditions || []);
    if (active.has(key)) active.delete(key);
    else {
      active.add(key);
      // «Больше эмодзи» и «Без эмодзи» — взаимоисключающие
      if (key === 'emojiMore') active.delete('emojiNone');
      if (key === 'emojiNone') active.delete('emojiMore');
    }
    state.conditions = [...active];
    syncConditionChips();
  }

  function getSelectedConditionInstructions() {
    const dict = GEN_CONDITION_INSTRUCTION[I18N.lang() === 'en' ? 'en' : 'ru'];
    return (state.conditions || [])
      .map((key) => dict[key])
      .filter(Boolean);
  }

  /* ---------- Быстрые кнопки доработки результата ---------- */
  const REFINE_TASKS = {
    ru: {
      short: 'Сократи текст примерно вдвое, сохранив все ключевые выгоды.',
      detailed:
        'Сделай текст подробнее: раскрой детали, выгоды и преимущества, добавь убедительные аргументы, сохранив живость и структуру.',
      emojiMore:
        'Добавь в текст уместные эмодзи для живости, без фанатизма — максимум 1 эмодзи на абзац.',
      emojiLess: 'Убери из текста все эмодзи, сохранив смысл и структуру.',
      cta: 'Добавь в конец чёткий призыв к действию (написать/позвонить/оставить заявку), остальной текст не меняй.',
      list: 'Переоформи ключевые преимущества и характеристики списком, сохранив смысл и продающие формулировки.',
      another:
        'Предложи полностью другой вариант текста: сохрани суть и факты, но измени подачу, формулировки и структуру — чтобы получился свежий вариант.'
    },
    en: {
      short: 'Shorten the text by about half while keeping all key benefits.',
      detailed:
        'Make the text more detailed: expand on details, benefits and advantages, add persuasive arguments while keeping it lively and well-structured.',
      emojiMore:
        'Add appropriate emojis to make the text livelier, without overdoing it — at most 1 emoji per paragraph.',
      emojiLess: 'Remove all emojis from the text while keeping the meaning and structure.',
      cta: 'Add a clear call to action at the end (write/call/leave a request), do not change the rest of the text.',
      list: 'Reformat the key advantages and specs as a list while keeping the meaning and selling wording.',
      another:
        'Suggest a completely different version of the text: keep the essence and facts, but change the delivery, wording and structure — so it feels fresh.'
    }
  };

  async function refineResult(kind) {
    const lang = I18N.lang() === 'en' ? 'en' : 'ru';
    const instruction = REFINE_TASKS[lang][kind] || REFINE_TASKS.ru[kind];
    if (!instruction || state.loading) return;
    // Доработка всегда берёт актуальный текст из поля результата,
    // включая правки, сделанные руками.
    const current = els.result.value.trim();
    if (!current) return;
    state.result = els.result.value;
    saveDraft();

    setLoading(true);
    hideResultMsg();
    currentRequestId = `ref-${safeUuid()}`;
    try {
      const res = await send('PROS_REFINE', {
        text: current,
        instruction,
        requestId: currentRequestId,
        lang
      });
      if (res?.ok) {
        state.result = res.text;
        renderResult();
        saveDraft();
      } else {
        showResultMsg(res?.error || t('result.errRefine'));
      }
    } catch (err) {
      showResultMsg(String(err?.message || err));
    } finally {
      currentRequestId = null;
      setLoading(false);
    }
  }

  /* ---------- История последних генераций (до 10 шт.) ---------- */
  const HISTORY_LIMIT = 10;

  async function pushHistory(item) {
    const { prosHistory } = await STORE.get('prosHistory');
    const list = Array.isArray(prosHistory) ? prosHistory : [];
    list.unshift({ id: `h-${Date.now()}`, at: new Date().toISOString(), ...item });
    await STORE.set({ prosHistory: list.slice(0, HISTORY_LIMIT) });
    renderHistory();
  }

  async function renderHistory() {
    const wrap = $('#history-wrap');
    if (!wrap) return;
    const { prosHistory } = await STORE.get('prosHistory');
    const list = Array.isArray(prosHistory) ? prosHistory : [];
    wrap.hidden = !list.length;
    $('#history-list').innerHTML = list
      .map(
        (h) => `
      <button class="pros-history__item" data-history="${esc(h.id)}" title="${esc(t('history.restore'))}">
        <span class="pros-history__text">${esc(String(h.text).slice(0, 90))}${String(h.text).length > 90 ? '…' : ''}</span>
        <span class="pros-history__meta">${esc(String(h.prompt || '').slice(0, 50))} · ${fmtChatTime(h.at)}</span>
      </button>`
      )
      .join('');
  }

  async function restoreHistory(id) {
    const { prosHistory } = await STORE.get('prosHistory');
    const item = (Array.isArray(prosHistory) ? prosHistory : []).find(
      (h) => h.id === id
    );
    if (!item) return;
    state.result = item.text;
    renderResult();
    saveDraft();
    els.result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function clearHistory() {
    await STORE.set({ prosHistory: [] });
    renderHistory();
  }

  /** Скрыть счётчик символов (пустой результат / генерация / ошибка). */
  function hideCount() {
    if (!els.count) return;
    els.count.textContent = `0 ${t('result.chars')}`;
    els.count.hidden = true;
  }

  /** Счётчик строго по актуальному тексту в поле РЕЗУЛЬТАТ (реальное время). */
  function syncCount() {
    if (!els.count) return;
    const len = els.result.value.length;
    if (len) {
      els.count.textContent = `${len} ${t('result.chars')}`;
      els.count.hidden = false;
    } else {
      hideCount();
    }
  }

  function showResultMsg(text) {
    if (!els.resultMsg) return;
    els.resultMsg.hidden = false;
    els.resultMsg.className = 'pros-status pros-result-msg is-error';
    els.resultMsg.textContent = text;
  }

  function hideResultMsg() {
    if (!els.resultMsg) return;
    els.resultMsg.hidden = true;
    els.resultMsg.textContent = '';
  }

  /** Плашка «модель не поддерживает фото»: показать/скрыть. */
  function setVisionNotice(on) {
    const el = $('#pros-vision-notice');
    if (!el) return;
    if (on) {
      el.textContent = t('vision.notice');
      el.hidden = false;
    } else {
      el.hidden = true;
      el.textContent = '';
    }
  }

  /** Кнопки «Копировать»/«Очистить» и панель постобработки. */
  function updateResultControls() {
    const has = !!els.result.value.trim();
    if (els.copy) els.copy.disabled = !has;
    if (els.clear) els.clear.disabled = !els.result.value.length;
    if (els.quick) els.quick.hidden = !has || state.loading;
  }

  /** Ручное редактирование результата: синхронизируем состояние и счётчик. */
  function onResultInput() {
    state.result = els.result.value;
    els.result.classList.remove('is-error');
    hideResultMsg();
    syncCount();
    updateResultControls();
    saveDraft();
  }

  function renderResult() {
    const text = state.result || '';
    // Не перетираем правки пользователя, пока он печатает
    if (els.result.value !== text) els.result.value = text;
    els.result.classList.remove('is-error');
    hideResultMsg();
    syncCount();
    updateResultControls();
  }

  /** Кнопка «Очистить»: поле результата, счётчик и панель постобработки. */
  function clearResult() {
    if (state.loading) return;
    state.result = '';
    els.result.value = '';
    els.result.classList.remove('is-error');
    hideResultMsg();
    setVisionNotice(false);
    hideCount();
    updateResultControls();
    saveDraft();
    els.result.focus();
  }

  async function copyResult() {
    const current = els.result.value;
    if (!current) return;
    await copyText(current);
    const span = els.copy.querySelector('span');
    const old = span.textContent;
    els.copy.classList.add('is-done');
    span.textContent = t('result.copied');
    setTimeout(() => {
      els.copy.classList.remove('is-done');
      span.textContent = old;
    }, 1600);
  }

  /** Копирование номера кошелька ЮMoney (кнопка на экране и в окне доната). */
  async function copyWallet(btn = $('#wallet-copy'), statusEl = $('#donate-status')) {
    if (!btn) return;
    const span = btn.querySelector('span');
    const old = span ? span.textContent : '';
    const ok = await copyText(WALLET_RAW);

    if (span) span.textContent = ok ? t('result.copied') : t('common.copyErr');
    btn.classList.toggle('is-done', ok);
    setStatus(statusEl, ok ? t('donate.walletCopied') : t('donate.walletErr'), ok ? 'ok' : 'error');
    setTimeout(() => {
      if (span) span.textContent = old;
      btn.classList.remove('is-done');
    }, 1600);
  }

  /* =======================================================================
   * ОТЗЫВЫ
   * ===================================================================== */
  function bindStars() {
    $('#review-stars').addEventListener('click', (e) => {
      const b = e.target.closest('[data-star]');
      if (!b) return;
      state.reviewRating = Number(b.dataset.star);
      $$('#review-stars [data-star]').forEach((s) => {
        s.classList.toggle('is-on', Number(s.dataset.star) <= state.reviewRating);
      });
    });
  }

  async function sendReview() {
    const statusEl = $('#review-status');
    const text = $('#review-text').value;

    if (!state.user || state.user.role === 'admin') {
      setStatus(statusEl, t('review.errLogin'), 'error');
      return;
    }

    const res = await send('PROS_SUBMIT_REVIEW', {
      userId: state.user.userId,
      userName: state.user.name,
      rating: state.reviewRating,
      text
    });

    if (res?.ok) {
      $('#review-text').value = '';
      setStatus(statusEl, t('review.ok'), 'ok');
    } else {
      setStatus(statusEl, res?.error || t('review.errFail'), 'error');
    }
  }

  /* =======================================================================
   * ДОНАТ: окно с QR-кодом, оплатой и копированием ссылки
   * ===================================================================== */

  /** Разметка карточки окна доната (QR + способы оплаты). */
  function donateModalHtml() {
    let qrSvg = '';
    if (PAY_URL) {
      try {
        qrSvg = QR.toSvg(PAY_URL, { size: 160, margin: 4 });
      } catch {
        qrSvg = '';
      }
    }
    const qrBlock = qrSvg
      ? `<div class="pros-donate-qr">${qrSvg}</div>`
      : `<div class="pros-donate-qr pros-donate-qr--empty"><span>${esc(t('donate.qrEmpty'))}</span></div>`;

    return `
      <div class="pros-donate-card">
        <!-- 1. Реквизиты ЮMoney -->
        <div class="pros-wallet">
          <div class="pros-wallet__meta">
            <span class="pros-wallet__label">${esc(walletBrand())} · ${esc(walletLabel())}</span>
            <span class="pros-wallet__number">${esc(WALLET_FMT)}</span>
          </div>
          <button type="button" id="donate-wallet-copy" class="pros-btn pros-btn--gold pros-btn--sm">
            ${ICONS.copy}<span>${esc(t('donate.copyNumber'))}</span>
          </button>
        </div>

        <!-- 2. Оплата и копирование ссылки -->
        <div class="pros-donate-card__actions">
          <button id="donate-pay" class="pros-btn pros-btn--primary pros-donate-card__pay">
            <span>${esc(t('donate.pay'))}</span>
          </button>
          <button id="donate-copy-link" class="pros-btn pros-btn--ghost pros-donate-card__copy">
            ${ICONS.copy}<span>${esc(t('donate.copyLink'))}</span>
          </button>
        </div>

        <!-- 3. QR-код и подпись -->
        <div class="pros-donate-card__qr">
          ${qrBlock}
          <p class="pros-donate-caption">
            ${esc(t('donate.scanHint'))}
          </p>
        </div>

        <div id="donate-modal-status" class="pros-status" hidden></div>
      </div>`;
  }

  /** Открыть окно доната по кнопке «Помочь автору». */
  function openDonateModal() {
    if (state.user?.role === 'admin') return;
    resetModalBox();
    els.modalTitle.textContent = t('btn.donate');
    els.modalBox.classList.remove('is-rate');
    els.modalBox.classList.add('is-donate', 'is-half');
    els.modalBody.innerHTML = donateModalHtml();
    els.modalBody.scrollTop = 0;
    els.modal.hidden = false;
    activeModal = { type: 'donate' };
  }

  /** Отправка события доната на вебхук (не блокирует интерфейс). */
  function sendDonateEvent(amount = null) {
    send('PROS_WEBHOOK', { event: 'donate', amount: amount ?? null }).catch(() => {});
  }

  /** Оценка в окне «Оценить расширение» (1–5 звёзд). */
  function setRateRating(n) {
    if (!(n >= 1 && n <= 5)) return;
    state.rateRating = n;
    $$('#rate-stars [data-rate-star]').forEach((s) => {
      s.classList.toggle('is-on', Number(s.dataset.rateStar) <= n);
    });
    const link = $('#rate-store-link');
    if (link && n !== 5) link.hidden = true;
  }

  /** Основная кнопка: открыть базовую страницу оплаты в новой вкладке. */
  function openDonatePay() {
    const statusEl = $('#donate-modal-status');
    if (!PAY_URL) {
      setStatus(statusEl, t('donate.noPayUrl'), 'error');
      return;
    }
    try {
      window.open(PAY_URL, '_blank', 'noopener');
      setStatus(statusEl, t('donate.payOpened'), 'ok');
    } catch {
      setStatus(statusEl, t('donate.payErr'), 'error');
      return;
    }
    sendDonateEvent(null);
  }

  /** Вторая кнопка: скопировать базовую ссылку на оплату через PROS_UI.copyText. */
  async function copyDonateLink(btn) {
    const span = btn.querySelector('span');
    const old = span.textContent;
    const statusEl = $('#donate-modal-status');
    const uiCopy = globalThis.PROS_UI?.copyText || copyText;
    const ok = await uiCopy(PAY_URL);

    span.textContent = ok ? t('result.copied') : t('common.copyErr');
    btn.classList.toggle('is-done', ok);
    setStatus(
      statusEl,
      ok ? t('donate.linkCopied') : t('donate.linkErr'),
      ok ? 'ok' : 'error'
    );
    if (ok) sendDonateEvent(null);
    setTimeout(() => {
      span.textContent = old;
      btn.classList.remove('is-done');
    }, 1600);
  }

  /* =======================================================================
   * ОКНО «ОЦЕНИТЬ РАСШИРЕНИЕ»
   * ----------------------------------------------------------------------------
   * Оценка 1–5, текст отзыва, защита от повторной отправки (флаг
   * prosReviewState в chrome.storage.local) и опциональная ссылка
   * на Chrome Web Store после пятёрки.
   * ===================================================================== */

  /** Ссылка на страницу расширения в Chrome Web Store (если доступна). */
  function storeReviewUrl() {
    const fromCfg = String(CFG.links?.storeReviewUrl || '').trim();
    if (fromCfg) return fromCfg;
    try {
      const id = chrome.runtime.id;
      return id ? `https://chromewebstore.google.com/detail/${id}` : '';
    } catch {
      return '';
    }
  }

  /** Разметка окна оценки (только статика — пользовательский ввод не в HTML). */
  function rateModalHtml() {
    const store = storeReviewUrl();
    const stars = [1, 2, 3, 4, 5]
      .map(
        (n) =>
          `<button type="button" data-rate-star="${n}" class="${n <= state.rateRating ? 'is-on' : ''}" aria-label="${esc(t('rate.starAria', { n }))}">★</button>`
      )
      .join('');

    return `
      <div class="pros-rate">
        <p class="pros-hint" id="rate-hint">
          ${esc(t('rate.hint'))}
        </p>
        <div class="pros-stars" id="rate-stars" role="group" aria-label="${esc(t('rate.starsAria'))}">${stars}</div>
        <label class="pros-field">
          <span class="pros-label">${esc(t('rate.review'))}</span>
          <textarea id="rate-comment" class="pros-input" rows="5" maxlength="1000"
            placeholder="${esc(t('review.ph'))}"></textarea>
          <span class="pros-char-count" id="rate-count">0 / 1000</span>
        </label>
        <button id="rate-send" class="pros-btn pros-btn--primary">
          <span class="pros-btn__spinner"></span>
          <span class="pros-btn__label">${esc(t('rate.send'))}</span>
        </button>
        <div id="rate-status" class="pros-status" hidden></div>
        ${
          store
            ? `<a id="rate-store-link" class="pros-store-link" href="${esc(store)}" target="_blank" rel="noopener noreferrer" hidden>${esc(t('rate.store'))}</a>`
            : ''
        }
      </div>`;
  }

  /** Обновление счётчика символов в поле отзыва (лимит 1000). */
  function updateRateCount() {
    const ta = $('#rate-comment');
    const counter = $('#rate-count');
    if (ta && counter) counter.textContent = `${ta.value.length} / 1000`;
  }

  /** Открыть окно «Оценить расширение» (читаем флаг уже отправленного отзыва). */
  async function openRateModal() {
    if (state.user?.role === 'admin') return;
    resetModalBox();
    els.modalTitle.textContent = t('btn.rate');
    els.modalBox.classList.remove('is-donate', 'is-half');
    els.modalBox.classList.add('is-rate');
    els.modalBody.innerHTML = rateModalHtml();
    els.modalBody.scrollTop = 0;
    els.modal.hidden = false;
    activeModal = { type: 'rate' };
    updateRateCount();

    const statusEl = $('#rate-status');
    const saved = await send('PROS_REVIEW_STATE');
    const st = saved?.state;
    if (st?.submittedAt) {
      state.rateRating = Number(st.rating) || 5;
      $$('#rate-stars [data-rate-star]').forEach((s) => {
        s.classList.toggle('is-on', Number(s.dataset.rateStar) <= state.rateRating);
      });
      const comment = $('#rate-comment');
      if (comment && st.comment) comment.value = String(st.comment).slice(0, 1000);
      updateRateCount();
      setStatus(
        statusEl,
        t('rate.already', { rating: state.rateRating, date: fmtDateTime(st.submittedAt) }),
        'ok'
      );
      const btn = $('#rate-send');
      if (btn) btn.querySelector('.pros-btn__label').textContent = t('rate.update');
      if (state.rateRating === 5) showStoreLink();
    }
  }

  /** Показать аккуратную ссылку на Chrome Web Store (после оценки в 5 ★). */
  function showStoreLink() {
    const link = $('#rate-store-link');
    if (link) link.hidden = false;
  }

  /** Отправка оценки из окна «Оценить расширение». */
  async function sendRateModal() {
    const statusEl = $('#rate-status');
    const btn = $('#rate-send');
    const rating = state.rateRating;
    const raw = $('#rate-comment')?.value || '';
    const text = raw.trim();

    if (!(rating >= 1 && rating <= 5)) {
      setStatus(statusEl, t('rate.errRating'), 'error');
      return;
    }
    // Дублирующая проверка лимита перед отправкой на вебхук
    if (raw.length > 1000 || text.length > 1000) {
      setStatus(statusEl, t('rate.errLimit'), 'error');
      return;
    }
    if (text.length < 3) {
      setStatus(statusEl, t('rate.errShort'), 'error');
      return;
    }
    if (!btn || btn.disabled) return;
    setBtnLoading(btn, true);

    const isUser = state.user && state.user.role !== 'admin';
    let res;
    if (isUser) {
      /* Обычный пользователь: отзыв попадает и в хранилище расширения. */
      res = await send('PROS_SUBMIT_REVIEW', {
        userId: state.user.userId,
        userName: state.user.name,
        rating,
        text
      });
    } else {
      /* Гость или админ: только событие на вебхук + локальный флаг. */
      res = await send('PROS_WEBHOOK', { event: 'review', rating, comment: text });
    }

    /* Флаг «отзыв принят» — в любом случае, чтобы показать статус. */
    await send('PROS_REVIEW_STATE_SAVE', {
      rating,
      comment: text,
      submittedAt: new Date().toISOString()
    });

    setBtnLoading(btn, false);
    btn.querySelector('.pros-btn__label').textContent = t('rate.update');

    if (res?.ok) {
      setStatus(statusEl, t('rate.ok'), 'ok');
      if (rating === 5) showStoreLink();
    } else {
      setStatus(statusEl, res?.error || t('rate.errFail'), 'error');
    }
  }

  /* =======================================================================
   * НАСТРОЙКИ ИИ
   * ===================================================================== */
  // Статус проверки связи храним отдельно для каждого режима (cloud/local),
  // чтобы результат одного не «протекал» на вкладку другого.
  const settingsStatus = {
    cloud: null, // { text, type } | null
    local: null
  };
  const settingsStatusToken = { cloud: 0, local: 0 };

  function getActiveProvider() {
    return $('#pros-provider .is-active')?.dataset.p || 'cloud';
  }

  /**
   * Считаем ИИ-агента настроенным, если сохранены рабочие настройки:
   * введён API-ключ для облака ИЛИ сохранены URL и модель локального агента.
   */
  function isAgentConfigured(s = null) {
    const st = s || { ...DEFAULT_SETTINGS };
    if (st.apiKey?.trim()) return true;
    return Boolean(st.localUrl?.trim() && st.localModel?.trim());
  }

  /**
   * Настроен ли ИИ по фактически сохранённым настройкам (без дефолтов):
   * есть облачный API-ключ ИЛИ сохранены URL и модель локального агента.
   */
  async function isAiConfiguredSaved() {
    const { prosSettings } = await STORE.get('prosSettings');
    const s = prosSettings || {};
    return Boolean(
      s.apiKey?.trim() ||
        (s.localUrl?.trim() && s.localModel?.trim()) ||
        s.localImageUrl?.trim()
    );
  }

  /** Понятная подсказка «ИИ не настроен» + кнопка перехода в настройки. */
  function showSetupHint(el, extraClass = '') {
    if (!el) return;
    el.hidden = false;
    el.className = 'pros-status' + (extraClass ? ` ${extraClass}` : '') + ' is-error';
    el.textContent = t('gen.errNotConfigured');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pros-btn pros-btn--ghost pros-btn--sm';
    btn.style.marginLeft = '8px';
    btn.textContent = t('gen.openSettings');
    btn.addEventListener('click', () => setView('settings'), { once: true });
    el.appendChild(btn);
  }

  /**
   * Плашка «Нужна помощь с настройкой?» видна только обычным
   * пользователям и только пока агент не настроен. После сохранения
   * рабочих настроек скрывается; при сбросе возвращается.
   */
  function syncAiHelpVisibility() {
    const el = $('#settings-ai-help');
    if (!el) return;
    const isAdmin = state.user?.role === 'admin';
    if (isAdmin) {
      el.hidden = true;
      return;
    }
    const s = readSettings();
    el.hidden = isAgentConfigured(s);
  }

  function renderSettingsStatus() {
    const el = $('#set-status');
    if (!el) return;
    const st = settingsStatus[getActiveProvider()];
    if (!st) {
      el.hidden = true;
      el.textContent = '';
      el.className = 'pros-status';
      return;
    }
    setStatus(el, st.text, st.type);
  }

  function setSettingsStatus(provider, text, type) {
    settingsStatus[provider] = { text, type };
    if (getActiveProvider() === provider) renderSettingsStatus();
  }

  function clearSettingsStatus(provider) {
    settingsStatusToken[provider]++;
    settingsStatus[provider] = null;
    if (getActiveProvider() === provider) renderSettingsStatus();
  }

  async function fillSettingsForm() {
    const { prosSettings } = await STORE.get('prosSettings');
    const s = { ...DEFAULT_SETTINGS, ...(prosSettings || {}) };

    $('#set-cloud-url').value = s.cloudUrl;
    // Реальный ключ в поле не показываем: только плейсхолдер о его наличии
    storedApiKey = String(s.apiKey || '');
    const keyInput = $('#set-api-key');
    keyInput.value = '';
    keyInput.placeholder = storedApiKey ? t('set.keyStored') : 'sk-...';
    $('#set-cloud-model').value = s.cloudModel;
    $('#set-image-model').value = s.imageModel || '';
    $('#set-local-url').value = s.localUrl;
    $('#set-local-image-url').value = s.localImageUrl || '';
    $('#set-local-model').value = s.localModel;
    settingsStatus.cloud = null;
    settingsStatus.local = null;
    settingsStatusToken.cloud++;
    settingsStatusToken.local++;
    setProvider(s.provider);
    settingsDirty = false;
    syncAiHelpVisibility();
  }

  function setProvider(p) {
    $('#pros-provider').querySelectorAll('button').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.p === p);
    });
    $$('.pros-pane').forEach((pane) => {
      pane.hidden = pane.dataset.pane !== p;
    });
    renderSettingsStatus();
  }

  function readSettings() {
    const keyInput = $('#set-api-key');
    const typedKey = keyInput ? keyInput.value.trim() : '';
    // Пустое поле = оставляем ранее сохранённый ключ; новый ключ — перезаписываем
    if (typedKey) {
      storedApiKey = typedKey;
      if (keyInput) {
        keyInput.value = '';
        keyInput.placeholder = t('set.keyStored');
      }
    }
    return {
      provider: $('#pros-provider .is-active')?.dataset.p || 'cloud',
      cloudUrl: $('#set-cloud-url').value.trim(),
      apiKey: storedApiKey,
      cloudModel: $('#set-cloud-model').value.trim(),
      imageModel: $('#set-image-model')?.value.trim() || '',
      localUrl: $('#set-local-url').value.trim(),
      localImageUrl: $('#set-local-image-url')?.value.trim() || '',
      localModel: $('#set-local-model').value.trim()
    };
  }

  async function testConnection() {
    const provider = getActiveProvider();
    const token = ++settingsStatusToken[provider];
    setSettingsStatus(provider, t('set.checking'));
    await STORE.set({ prosSettings: readSettings() });
    const res = await send('PROS_PING');
    // Пока шла проверка, поля могли изменить — старый результат не показываем.
    if (settingsStatusToken[provider] !== token) return;
    setSettingsStatus(provider, res?.message || t('set.err'), res?.ok ? 'ok' : 'error');
  }

  /* =======================================================================
   * ЧАТ ПОДДЕРЖКИ (пользователь ↔ администратор)
   * UI у пользователя показывает только ТЕКУЩУЮ сессию диалога:
   * после «Завершить диалог» или при новом обращении окно очищается,
   * но все сообщения навсегда остаются в базе (привязка к User ID).
   * ===================================================================== */
  let chatSessionId = null; // id нашей последней отправленной реплики
  let chatLastRenderKey = '';
  let chatEnded = false;

  /** Загрузка своего треда и отрисовка переписки (silent — без мигания при поллинге). */
  async function loadChatThread(silent = false) {
    if (!state.user) return;
    const log = $('#chat-log');
    if (!log) return;
    if (silent && chatEnded) return;
    if (!silent) {
      chatEnded = false;
      log.innerHTML = `<div class="pros-empty">${esc(t('chat.loading'))}</div>`;
    }

    // PROS_CHAT_THREAD на стороне background помечает ответы админа
    // прочитанными — значок непрочитанного сбрасывается при открытии «Поддержки»
    const res = await send('PROS_CHAT_THREAD', { userId: state.user.userId });
    if (silent && !res?.ok) return;
    const list = res?.ok ? res.messages : [];

    if (!list.length) {
      chatSessionId = null;
      if (!silent || chatLastRenderKey !== 'empty') {
        log.innerHTML = `<div class="pros-empty">${esc(t('chat.empty'))}</div>`;
      }
      chatLastRenderKey = 'empty';
      $('#chat-end').hidden = true;
      return;
    }

    // Показываем только сообщения текущей сессии: от нашей последней
    // отправленной реплики и позже. Всё остальное — в архиве у админа.
    const anchorIdx = chatSessionId
      ? list.findIndex((m) => m.id === chatSessionId)
      : -1;
    const visible = anchorIdx === -1 ? list.slice(-1) : list.slice(anchorIdx);
    const renderKey = `${chatSessionId || ''}:${visible.map((m) => m.id).join(',')}`;
    if (silent && renderKey === chatLastRenderKey) return;
    chatLastRenderKey = renderKey;

    const stickToBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    const prevScrollTop = log.scrollTop;

    log.innerHTML = visible
      .map(
        (m) => `
      <div class="pros-chat__msg ${m.from === 'admin' ? 'is-admin' : 'is-user'}">
        <div class="pros-chat__bubble">${esc(m.text)}</div>
        <div class="pros-chat__time">
          ${m.from === 'admin' ? esc(t('chat.admin')) + ' · ' : ''}${fmtChatTime(m.createdAt)}
        </div>
      </div>`
      )
      .join('');
    if (!silent || stickToBottom) log.scrollTop = log.scrollHeight;
    else log.scrollTop = prevScrollTop;

    // «Завершить диалог» показываем, только если есть что завершать
    $('#chat-end').hidden = visible.length === 0;
  }

  async function sendChatMessage() {
    const input = $('#chat-input');
    const text = input.value.trim();
    if (!text) return;
    if (!state.user || state.user.role === 'admin') return;

    const btn = $('#chat-send');
    setBtnLoading(btn, true);
    const res = await send('PROS_CHAT_SEND', {
      userId: state.user.userId,
      userName: state.user.name,
      text
    });
    setBtnLoading(btn, false);

    if (res?.ok) {
      chatSessionId = res.message?.id || null;
      chatEnded = false;
      input.value = '';
      await loadChatThread();
    } else {
      alert(res?.error || t('chat.errSend'));
    }
  }

  /** «Завершить диалог»: очищаем окно пользователя (данные в базе не трогаем). */
  async function endChatSession() {
    chatSessionId = null;
    chatEnded = true;
    chatLastRenderKey = 'ended';
    const log = $('#chat-log');
    log.innerHTML = `<div class="pros-empty">${esc(t('chat.ended'))}</div>`;
    $('#chat-end').hidden = true;
    $('#chat-input').focus();
  }

  /* =======================================================================
   * АДМИН-ПАНЕЛЬ
   * ===================================================================== */
  let adminTab = 'users';
  let adminOpenThreadId = null;
  let adminThreadsKey = '';
  let adminThreadKey = '';

  /* =======================================================================
   * АВТО-ПОЛЛИНГ ЧАТА (личный чат пользователя и «Обращения» в админке)
   * Каждые 5 секунд мягко обновляем открытый список/тред, пока виджет
   * виден, вкладка браузера активна и открыт соответствующий раздел.
   * ===================================================================== */
  const CHAT_POLL_MS = 5000;
  let chatPollTimer = null;

  function chatPollingActive() {
    if (!state.visible || state.collapsed) return false;
    if (document.visibilityState === 'hidden') return false;
    if (!state.user) return false;
    if (state.view === 'chat') return state.user.role !== 'admin';
    if (state.view === 'admin') {
      return state.user.role === 'admin' && adminTab === 'chat';
    }
    return false;
  }

  function stopChatPolling() {
    if (chatPollTimer) {
      clearInterval(chatPollTimer);
      chatPollTimer = null;
    }
  }

  function syncChatPolling() {
    if (!chatPollingActive()) {
      stopChatPolling();
      return;
    }
    if (chatPollTimer) return;
    chatPollTimer = setInterval(() => {
      if (!chatPollingActive()) {
        stopChatPolling();
        return;
      }
      pollChatOnce();
    }, CHAT_POLL_MS);
  }

  async function pollChatOnce() {
    if (!chatPollingActive()) return;
    if (state.view === 'chat') {
      await loadChatThread(true);
    } else if (state.view === 'admin' && adminTab === 'chat') {
      if (adminOpenThreadId) await refreshAdminThread(adminOpenThreadId, true);
      else await refreshAdminThreads();
    }
  }

  function adminThreadsSignature(threads) {
    return threads
      .map((x) => `${x.userId}:${x.unread}:${x.lastAt}:${x.lastText}`)
      .join('|');
  }

  function renderAdminThreads(threads) {
    const content = $('#admin-content');
    if (!content) return;
    const unreadTotal = threads.reduce((n, x) => n + x.unread, 0);
    setUnreadBadge(unreadTotal);

    // Кнопки экспорта доступны, пока есть хоть одно обращение
    $('#admin-export-chat').hidden = threads.length === 0;
    $('#admin-export-chat-json').hidden = threads.length === 0;

    if (!threads.length) {
      content.innerHTML = `<div class="pros-empty">${esc(t('admin.noThreads'))}</div>`;
      return;
    }
    content.innerHTML = threads
      .map(
        (x) => `
        <div class="pros-chat-row ${x.unread ? 'is-unread' : ''}" data-chat-thread="${esc(x.userId)}">
          <div class="pros-chat-row__head">
            <b>${esc(x.userName)}</b>
            <span class="pros-uid">${esc(x.userId)}</span>
            ${x.unread ? `<span class="pros-chat__count">${esc(x.unread)}</span>` : ''}
          </div>
          <div class="pros-chat-row__last">${esc(String(x.lastText).slice(0, 90))}</div>
          <div class="pros-chat__time">${fmtChatTime(x.lastAt)}</div>
        </div>`
      )
      .join('');
  }

  /** Мягкое обновление списка тредов без мигания (только при изменениях). */
  async function refreshAdminThreads() {
    if (state.user?.role !== 'admin' || adminTab !== 'chat' || adminOpenThreadId) return;
    const chat = await send('PROS_CHAT_THREADS');
    if (!chat?.ok) return;
    const threads = chat.threads || [];
    const sig = adminThreadsSignature(threads);
    setUnreadBadge(threads.reduce((n, x) => n + x.unread, 0));
    if (sig === adminThreadsKey) return;
    adminThreadsKey = sig;
    renderAdminThreads(threads);
  }

  function adminThreadSignature(list) {
    return list.map((m) => `${m.id}:${m.read ? 1 : 0}`).join(',');
  }

  function renderAdminThreadLog(list) {
    return list
      .map(
        (m) => `
            <div class="pros-chat__msg ${m.from === 'admin' ? 'is-admin' : 'is-user'}">
              <div class="pros-chat__bubble">${esc(m.text)}</div>
              <div class="pros-chat__time">
                ${m.from === 'admin' ? esc(t('chat.admin')) + ' · ' : esc(m.userName) + ' · '}${fmtChatTime(m.createdAt)}
              </div>
            </div>`
      )
      .join('');
  }

  /** Мягкое обновление открытого треда в админке (не сбрасывает поле ответа). */
  async function refreshAdminThread(userId, silent = true) {
    if (adminOpenThreadId !== userId) return;
    const res = await send('PROS_CHAT_THREAD', { userId });
    if (!res?.ok) return;
    const list = res.messages || [];
    const log = $('#admin-chat-log');
    if (!log) return;
    const sig = adminThreadSignature(list);
    if (silent && sig === adminThreadKey) return;
    adminThreadKey = sig;

    // Админ смотрит открытый тред — новые сообщения пользователя считаем прочитанными
    if (list.some((m) => m.from === 'user' && !m.read)) {
      await send('PROS_CHAT_READ', { userId });
      updateAdminUnreadBadge();
    }

    const stickToBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    const prevScrollTop = log.scrollTop;
    log.innerHTML = renderAdminThreadLog(list);
    if (!silent || stickToBottom) log.scrollTop = log.scrollHeight;
    else log.scrollTop = prevScrollTop;
  }

  async function loadAdminData() {
    if (state.user?.role !== 'admin') return;
    const content = $('#admin-content');
    content.innerHTML = `<div class="pros-empty">${esc(t('admin.loading'))}</div>`;

    const res = await send('PROS_ADMIN_DATA');
    if (!res?.ok) {
      content.innerHTML = `<div class="pros-empty">${esc(t('admin.err'))}: ${esc(res?.error)}</div>`;
      return;
    }

    // Статистика
    const usersCount = res.users.length;
    const donated = res.users.filter((u) => u.hasDonated).length;
    $('#admin-stats').innerHTML = `
      <div class="pros-stat"><b>${esc(usersCount)}</b><span>${esc(t('admin.statUsers'))}</span></div>
      <div class="pros-stat"><b>${esc(res.stats.generated || 0)}</b><span>${esc(t('admin.statGenerated'))}</span></div>
      <div class="pros-stat"><b>${esc(res.reviews.length)}</b><span>${esc(t('admin.statReviews'))}</span></div>
      <div class="pros-stat"><b>${esc(donated)}</b><span>${esc(t('admin.statDonates'))}</span></div>`;

    $('#admin-cloud').textContent = res.cloud ? t('admin.cloud') : t('admin.local');

    // Вкладка «Обращения пользователей»: список тредов + счётчик непрочитанного
    if (adminTab === 'chat') {
      adminOpenThreadId = null;
      const chat = await send('PROS_CHAT_THREADS');
      const threads = chat?.ok ? chat.threads : [];
      adminThreadsKey = adminThreadsSignature(threads);
      renderAdminThreads(threads);
      return;
    }

    adminOpenThreadId = null;
    adminThreadKey = '';
    $('#admin-export-chat').hidden = true;
    $('#admin-export-chat-json').hidden = true;

    // Вкладка
    if (adminTab === 'users') renderAdminUsers(res.users);
    else renderAdminReviews(res.reviews);

    // Бейдж непрочитанного актуален на любой вкладке админки
    await updateAdminUnreadBadge();
  }

  /** Открытый тред в админ-панели: переписка + поле ответа. */
  async function openAdminThread(userId) {
    const content = $('#admin-content');
    content.innerHTML = `<div class="pros-empty">${esc(t('chat.loading'))}</div>`;
    adminOpenThreadId = userId;
    adminThreadKey = '';
    syncChatPolling();

    // Открыли диалог — помечаем всё прочитанным и сразу гасим бейджи
    await send('PROS_CHAT_READ', { userId });
    updateAdminUnreadBadge();

    const res = await send('PROS_CHAT_THREAD', { userId });
    const list = res?.ok ? res.messages : [];
    adminThreadKey = adminThreadSignature(list);

    content.innerHTML = `
      <div class="pros-chat">
        <div class="pros-chat__log is-adminview" id="admin-chat-log">
          ${renderAdminThreadLog(list)}
        </div>
        <div class="pros-chat__composer">
          <textarea id="admin-chat-input" class="pros-input" rows="2" maxlength="2000"
            placeholder="${esc(t('admin.replyPh'))}"></textarea>
          <button id="admin-chat-send" class="pros-btn pros-btn--primary pros-btn--sm"
                  data-chat-reply="${esc(userId)}">${esc(t('admin.reply'))}</button>
        </div>
        <button id="admin-chat-back" class="pros-btn pros-btn--ghost pros-btn--sm">${esc(t('admin.back'))}</button>
      </div>`;

    const log = $('#admin-chat-log');
    log.scrollTop = log.scrollHeight;

    $('#admin-chat-back').addEventListener('click', () => {
      adminOpenThreadId = null;
      adminThreadKey = '';
      adminThreadsKey = '';
      syncChatPolling();
      loadAdminData();
    });
    $('#admin-chat-send').addEventListener('click', async () => {
      const input = $('#admin-chat-input');
      const text = input.value.trim();
      if (!text) return;
      const r = await send('PROS_CHAT_REPLY', { userId, text });
      if (r?.ok) {
        input.value = '';
        // Ответ отправлен — диалог прочитан, бейдж непрочитанного гаснем сразу
        updateAdminUnreadBadge();
        // Перерисовываем тред, не выходя из него
        openAdminThread(userId);
      } else {
        alert(r?.error || t('admin.errReply'));
      }
    });
    $('#admin-chat-input').addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        $('#admin-chat-send').click();
      }
    });
  }

  /** Установить значение бейджа непрочитанного на вкладке «Обращения». */
  function setUnreadBadge(n) {
    const badge = $('#chat-unread');
    if (!badge) return;
    badge.hidden = !n;
    badge.textContent = n;
  }

  /** Пересчитать непрочитанное и мгновенно обновить бейдж админки. */
  async function updateAdminUnreadBadge() {
    if (state.user?.role !== 'admin') return;
    const res = await send('PROS_CHAT_THREADS');
    const threads = res?.ok ? res.threads : [];
    setUnreadBadge(threads.reduce((n, t) => n + t.unread, 0));
  }

  /**
   * Экспорт архива переписок поддержки на диск ПК (для спорных моментов).
   * Фиксируются User ID, никнейм, дата/время каждого сообщения
   * и автор (Пользователь / Администратор).
   * @param {'txt'|'json'} format — читаемый текст или структурированный JSON.
   */
  async function exportChatHistory(format = 'txt') {
    let res;
    try {
      res = await send('PROS_CHAT_ALL');
    } catch (err) {
      console.warn('[Pros] exportChatHistory:', err);
      alert(t('admin.exportErr'));
      return;
    }
    if (!res?.ok) {
      alert(res?.error || t('admin.exportErr'));
      return;
    }
    const groups = res.groups || [];
    if (!groups.length) {
      alert(t('admin.exportEmpty'));
      return;
    }

    const stamp = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const fileStamp =
      `${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(stamp.getDate())}` +
      `_${pad(stamp.getHours())}${pad(stamp.getMinutes())}`;

    let blob;
    let filename;

    if (format === 'json') {
      // Структурированный JSON — для автоматической обработки/архива
      const payload = {
        app: 'Pros — гениально просто!',
        exportedAt: stamp.toISOString(),
        totalThreads: groups.length,
        threads: groups.map((g) => ({
          userId: g.userId,
          userName: g.userName,
          messages: g.messages.map((m) => ({
            author: m.from === 'admin' ? t('admin.authorAdmin') : t('admin.authorUser'),
            from: m.from,
            createdAt: m.createdAt,
            text: m.text
          }))
        }))
      };
      blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json;charset=utf-8'
      });
      filename = `pros-chat-archive_${fileStamp}.json`;
    } else {
      // Читаемый .txt — для человекочитаемого разбора
      const locale = I18N.lang() === 'en' ? 'en-US' : 'ru-RU';
      const lines = [
        t('admin.exportTitle'),
        `${t('admin.exported')}: ${stamp.toLocaleString(locale)}`,
        `${t('admin.totalThreads')}: ${groups.length}`,
        '='.repeat(60),
        ''
      ];
      for (const g of groups) {
        lines.push(`${t('export.user')}: ${g.userName}  |  ${t('export.id')}: ${g.userId}`);
        lines.push('-'.repeat(60));
        for (const m of g.messages) {
          const when = new Date(m.createdAt).toLocaleString(locale);
          const author = m.from === 'admin' ? t('admin.authorAdmin') : t('export.user');
          lines.push(`[${when}] ${author}: ${m.text}`);
        }
        lines.push('');
      }
      blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
        type: 'text/plain;charset=utf-8'
      });
      filename = `pros-chat-history_${fileStamp}.txt`;
    }

    const url = URL.createObjectURL(blob);
    try {
      // chrome.downloads недоступен в content script, поэтому скачиваем через Blob-ссылку
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
  }

  function renderAdminUsers(users) {
    const content = $('#admin-content');
    if (!users.length) {
      content.innerHTML = `<div class="pros-empty">${esc(t('admin.noUsers'))}</div>`;
      return;
    }
    content.innerHTML = `
      <table class="pros-table">
        <thead><tr>
          <th>User ID</th><th>${esc(t('admin.thName'))}</th><th>${esc(t('admin.thDonate'))}</th><th></th>
        </tr></thead>
        <tbody>
          ${users
            .map(
              (u) => `
            <tr data-uid="${esc(u.userId)}">
              <td class="pros-uid">${esc(u.userId)}</td>
              <td>
                ${esc(u.name)}
                ${u.hasDonated ? `<span class="pros-badge-gold">${esc(t('admin.donateBadge'))}</span>` : ''}
              </td>
              <td>
                <button class="pros-btn pros-btn--sm ${u.hasDonated ? '' : 'pros-btn--gold'}"
                        data-donate-toggle="${esc(u.userId)}" data-val="${!u.hasDonated}">
                  ${u.hasDonated ? esc(t('admin.donateOff')) : esc(t('admin.donateOn'))}
                </button>
              </td>
              <td>
                <button class="pros-btn pros-btn--sm pros-btn--danger"
                        data-user-del="${esc(u.userId)}" title="${esc(t('admin.del'))}">✕</button>
              </td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>`;
  }

  function renderAdminReviews(reviews) {
    const content = $('#admin-content');
    if (!reviews.length) {
      content.innerHTML = `<div class="pros-empty">${esc(t('admin.noReviews'))}</div>`;
      return;
    }
    content.innerHTML = `
      <table class="pros-table">
        <thead><tr>
          <th>User ID</th><th>${esc(t('admin.thName'))}</th><th>${esc(t('admin.thRating'))}</th><th>${esc(t('admin.thReview'))}</th><th></th>
        </tr></thead>
        <tbody>
          ${reviews
            .map((r) => {
              const rating = Math.min(5, Math.max(0, Number(r.rating) || 0));
              return `
            <tr>
              <td class="pros-uid">${esc(r.userId)}</td>
              <td>${esc(r.userName)}</td>
              <td>${'★'.repeat(rating)}${'☆'.repeat(5 - rating)}</td>
              <td class="pros-reviewtext">${esc(r.text)}</td>
              <td>
                <button class="pros-btn pros-btn--sm pros-btn--danger"
                        data-review-del="${esc(r.id)}" title="${esc(t('admin.del'))}">✕</button>
              </td>
            </tr>`;
            })
            .join('')}
        </tbody>
      </table>`;
  }

  function bindAdminActions() {
    $('#admin-tabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-t]');
      if (!b) return;
      adminTab = b.dataset.t;
      adminOpenThreadId = null;
      adminThreadsKey = '';
      adminThreadKey = '';
      $('#admin-tabs').querySelectorAll('button').forEach((x) => {
        x.classList.toggle('is-active', x === b);
      });
      loadAdminData();
      syncChatPolling();
    });

    $('#admin-refresh').addEventListener('click', loadAdminData);

    $('#admin-content').addEventListener('click', async (e) => {
      const donateBtn = e.target.closest('[data-donate-toggle]');
      const userDel = e.target.closest('[data-user-del]');
      const reviewDel = e.target.closest('[data-review-del]');
      const threadRow = e.target.closest('[data-chat-thread]');

      if (donateBtn) {
        const res = await send('PROS_ADMIN_TOGGLE_DONATE', {
          userId: donateBtn.dataset.donateToggle,
          value: donateBtn.dataset.val === 'true'
        });
        if (res?.ok) loadAdminData();
      }
      if (userDel) {
        if (!confirm(t('admin.delUserConfirm', { id: userDel.dataset.userDel }))) return;
        const res = await send('PROS_ADMIN_DELETE_USER', { userId: userDel.dataset.userDel });
        if (res?.ok) loadAdminData();
      }
      if (reviewDel) {
        const res = await send('PROS_ADMIN_DELETE_REVIEW', { id: reviewDel.dataset.reviewDel });
        if (res?.ok) loadAdminData();
      }
      if (threadRow) openAdminThread(threadRow.dataset.chatThread);
    });
  }

  /* =======================================================================
   * МОДАЛЬНЫЕ ОКНА
   * ===================================================================== */
  /** Сброс положения и размера модального окна перед открытием. */
  function resetModalBox() {
    modalDrag = { x: 0, y: 0 };
    if (!els.modalBox) return;
    els.modalBox.style.transform = '';
    els.modalBox.style.width = '';
    els.modalBox.style.height = '';
    els.modalBox.querySelector(':scope > header')?.classList.remove('is-dragging');
  }

  /** Закрыть модальное окно и сбросить его состояние. */
  function closeModal() {
    if (els.modal) els.modal.hidden = true;
    activeModal = null;
  }

  function openDoc(key) {
    const base = CFG.docs?.[key];
    if (!base) return;
    const doc = I18N.lang() === 'en' && base.en ? base.en : base;
    resetModalBox();
    els.modalBox.classList.remove('is-donate', 'is-rate', 'is-half');
    els.modalTitle.textContent = doc.title || base.title || '';
    els.modalBody.innerHTML = doc.html || base.html || '';
    els.modalBody.scrollTop = 0;
    els.modal.hidden = false;
    activeModal = { type: 'doc', key };
  }

  /** Перерисовать открытую модалку после смены языка интерфейса. */
  function rerenderModal() {
    if (!els.modal || els.modal.hidden || !activeModal) return;
    if (activeModal.type === 'doc') {
      openDoc(activeModal.key);
    } else if (activeModal.type === 'donate') {
      openDonateModal();
    } else if (activeModal.type === 'rate') {
      // Сохраняем уже набранный текст отзыва при перерисовке
      const comment = $('#rate-comment')?.value || '';
      openRateModal().then(() => {
        const ta = $('#rate-comment');
        if (ta && comment) {
          ta.value = comment;
          updateRateCount();
        }
      });
    }
  }

  /** Перетаскивание модального окна за его шапку в пределах панели. */
  function bindModalDrag() {
    const header = els.modalBox?.querySelector(':scope > header');
    if (!header) return;

    header.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button') || els.modal.hidden) return;
      e.preventDefault();
      const box = els.modalBox;
      const start = { x: e.clientX, y: e.clientY, ox: modalDrag.x, oy: modalDrag.y };
      const pRect = panel.getBoundingClientRect();
      const bRect = box.getBoundingClientRect();
      const baseLeft = bRect.left - modalDrag.x;
      const baseTop = bRect.top - modalDrag.y;
      const minX = pRect.left - baseLeft;
      const maxX = pRect.right - bRect.width - baseLeft;
      const minY = pRect.top - baseTop;
      const maxY = pRect.bottom - bRect.height - baseTop;

      header.setPointerCapture(e.pointerId);
      header.classList.add('is-dragging');

      const move = (ev) => {
        const nx = start.ox + (ev.clientX - start.x);
        const ny = start.oy + (ev.clientY - start.y);
        modalDrag.x = clamp(nx, Math.min(minX, maxX), Math.max(minX, maxX));
        modalDrag.y = clamp(ny, Math.min(minY, maxY), Math.max(minY, maxY));
        box.style.transform = `translate(${modalDrag.x}px, ${modalDrag.y}px)`;
      };
      const up = () => {
        header.classList.remove('is-dragging');
        header.removeEventListener('pointermove', move);
        header.removeEventListener('pointerup', up);
        header.removeEventListener('pointercancel', up);
      };
      header.addEventListener('pointermove', move);
      header.addEventListener('pointerup', up);
      header.addEventListener('pointercancel', up);
    });
  }

  /* =======================================================================
   * СОБЫТИЯ
   * ===================================================================== */
  function bindEvents() {
    // Кнопки шапки
    panel.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (!act) return;
      if (act === 'theme') setTheme(state.theme === 'dark' ? 'light' : 'dark');
      if (act === 'settings')
        state.view === 'settings' ? setView('main') : setView('settings');
      if (act === 'minimize') setCollapsed(true);
      if (act === 'close') setVisible(false);
      if (act === 'modal-close') closeModal();
      // Чип в шапке открывает профиль (общий для пользователя и админа)
      if (act === 'profile') setView('profile');
      // «Помочь автору» и «Оценить расширение» — из меню генерации и профиля
      if (act === 'donate') openDonateModal();
      if (act === 'rate') openRateModal();
    });

    // Футер: навигация, документы и переключатель языка RU | EN
    panel.querySelector('.pros-footer').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.nav) setView(btn.dataset.nav);
      if (btn.dataset.doc) openDoc(btn.dataset.doc);
      if (btn.dataset.lang) I18N.setLang(btn.dataset.lang);
    });

    // Кнопки «Написать в чат поддержки» (профиль, настройки)
    panel.addEventListener('click', (e) => {
      if (e.target.closest('[data-goto-chat]')) setView('chat');
    });

    // Вход / регистрация
    $('#login-btn').addEventListener('click', loginUser);
    $('#login-admin-btn').addEventListener('click', loginAdmin);
    $('#quick-login-btn').addEventListener('click', quickLogin);
    $('#quick-other-btn').addEventListener('click', () => {
      $('#login-quick-box').hidden = true;
      $('#login-user-box').hidden = false;
      $('#login-name').focus();
    });
    $('#login-name').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') loginUser();
    });
    $('#login-email').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') loginUser();
    });
    $('#login-admin-pass').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') loginAdmin();
    });
    // Скрытая корона в углу экрана входа — «премиум-режим»
    $('#premium-toggle').addEventListener('click', () => {
      const box = $('#login-admin-box');
      box.hidden = !box.hidden;
      $('#premium-toggle').classList.toggle('is-active', !box.hidden);
      if (!box.hidden) $('#login-admin-pass').focus();
    });

    // Чат поддержки (пользователь)
    $('#chat-send').addEventListener('click', sendChatMessage);
    $('#chat-end').addEventListener('click', endChatSession);
    $('#chat-input').addEventListener('keydown', (e) => {
      // Ctrl/Cmd + Enter — отправить; обычный Enter — новая строка
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        sendChatMessage();
      }
    });

    // Выход из аккаунта (настройки, профиль и админ-панель)
    $('#logout-btn').addEventListener('click', logout);
    $('#admin-logout').addEventListener('click', logout);
    $('#profile-logout').addEventListener('click', logout);
    $('#profile-delete').addEventListener('click', deleteAccount);
    $('#profile-settings').addEventListener('click', () => setView('settings'));

    // Ввод промта
    els.prompt.addEventListener('input', () => {
      state.prompt = els.prompt.value;
      saveDraft();
    });

    // Фото-референс: выбор файла, удаление, drag-and-drop, вставка из буфера
    els.photoAdd.addEventListener('click', () => els.photoInput.click());
    els.photoInput.addEventListener('change', () => {
      const file = els.photoInput.files?.[0];
      els.photoInput.value = '';
      if (file) handlePhotoFile(file);
    });
    els.photoRemove.addEventListener('click', clearPhoto);

    if (els.mainView) {
      ['dragenter', 'dragover'].forEach((ev) =>
        els.mainView.addEventListener(ev, (e) => {
          if (!e.dataTransfer?.types?.includes('Files')) return;
          e.preventDefault();
          els.mainView.classList.add('is-dragover');
        })
      );
      els.mainView.addEventListener('dragleave', (e) => {
        if (!els.mainView.contains(e.relatedTarget)) {
          els.mainView.classList.remove('is-dragover');
        }
      });
      els.mainView.addEventListener('drop', (e) => {
        els.mainView.classList.remove('is-dragover');
        const file = e.dataTransfer?.files?.[0];
        if (!file) return;
        e.preventDefault();
        e.stopPropagation();
        handlePhotoFile(file);
      });
    }

    // Ctrl+V с изображением в буфере обмена (работает в поле запроса)
    panel.addEventListener('paste', (e) => {
      if (state.view !== 'main') return;
      const items = [...(e.clipboardData?.items || [])];
      const item = items.find((it) => it.type && it.type.startsWith('image/'));
      if (!item) return;
      const file = item.getAsFile();
      if (!file) return;
      e.preventDefault();
      if (state.genMode === 'photo') handleImgSrcFile(file);
      else handlePhotoFile(file);
    });
    els.platform.addEventListener('change', () => {
      state.platform = els.platform.value;
      // Смена площадки: обновить анкету, если пользователь ещё не писал
      applyPromptTemplate();
    });
    els.tone.addEventListener('change', () => (state.tone = els.tone.value));

    els.generate.addEventListener('click', generate);
    els.copy.addEventListener('click', copyResult);
    els.clear.addEventListener('click', clearResult);

    // Ручное редактирование результата: счётчик и состояние — в реальном времени
    els.result.addEventListener('input', onResultInput);

    // Остановка генерации
    $('#gen-stop').addEventListener('click', stopGeneration);

    /* ---------- Вкладки «Текст / Фото» и панель изображений ---------- */
    $('#gen-tabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-gmode]');
      if (b) setGenMode(b.dataset.gmode);
    });
    $('#img-preset').addEventListener('change', onImagePresetChange);
    $('#img-w').addEventListener('input', onImageSizeInput);
    $('#img-h').addEventListener('input', onImageSizeInput);
    $('#img-unit').addEventListener('click', (e) => {
      const b = e.target.closest('[data-u]');
      if (b) setImageUnit(b.dataset.u);
    });
    $('#img-count').addEventListener('click', (e) => {
      const b = e.target.closest('[data-n]');
      if (b) setImageCount(Number(b.dataset.n));
    });
    $('#pros-img-generate').addEventListener('click', generateImage);
    $('#img-stop').addEventListener('click', stopGeneration);
    // Черновик промта для картинок — автосохранение
    $('#pros-img-prompt').addEventListener('input', () => {
      state.imgPrompt = $('#pros-img-prompt').value;
      saveImgPrompt();
    });
    // Кнопки «PNG» / «JPEG» под каждой карточкой результата,
    // слайдер «До/После» и кнопка «Вставить в объявление»
    $('#pros-img-result').addEventListener('input', (e) => {
      if (e.target.matches('.pros-img-compare__range')) updateImgCompare(e.target);
    });
    $('#pros-img-result').addEventListener('click', (e) => {
      const dl = e.target.closest('[data-img-dl]');
      if (dl) downloadGeneratedImage(dl);
      const ins = e.target.closest('[data-img-insert]');
      if (ins) insertGeneratedImage(ins);
    });

    // Пресеты-модификаторы: toggle-чипы, поле ввода не подменяют
    $('#img-style-presets').addEventListener('click', (e) => {
      const b = e.target.closest('[data-img-style]');
      if (b) toggleImgStylePreset(b.dataset.imgStyle);
    });

    // Исходное фото для img2img: выбор файла, удаление, Drag & Drop
    $('#img-src-add').addEventListener('click', () => $('#img-src-input').click());
    $('#img-src-input').addEventListener('change', () => {
      const inp = $('#img-src-input');
      const file = inp.files?.[0];
      inp.value = '';
      if (file) handleImgSrcFile(file);
    });
    $('#img-src-remove').addEventListener('click', clearImgSrc);
    const srcBox = $('#img-src-box');
    if (srcBox) {
      ['dragenter', 'dragover'].forEach((ev) =>
        srcBox.addEventListener(ev, (e) => {
          if (!e.dataTransfer?.types?.includes('Files')) return;
          e.preventDefault();
          srcBox.classList.add('is-dragover');
        })
      );
      srcBox.addEventListener('dragleave', (e) => {
        if (!srcBox.contains(e.relatedTarget)) srcBox.classList.remove('is-dragover');
      });
      srcBox.addEventListener('drop', (e) => {
        srcBox.classList.remove('is-dragover');
        const file = e.dataTransfer?.files?.[0];
        if (!file) return;
        e.preventDefault();
        e.stopPropagation();
        handleImgSrcFile(file);
      });
    }

    // Сила изменений (0.15–0.75, шаг 0.05)
    $('#img-strength').addEventListener('input', (e) => setImgStrength(e.target.value));

    // Доп. условия генерации: мультивыбор чипов
    els.conditions.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-cond]');
      if (chip) toggleCondition(chip.dataset.cond);
    });

    // Быстрые кнопки доработки результата
    els.quick.addEventListener('click', (e) => {
      const b = e.target.closest('[data-refine]');
      if (b) refineResult(b.dataset.refine);
    });

    // История генераций: клик — вернуть вариант, «Очистить» — стереть
    $('#history-list').addEventListener('click', (e) => {
      const b = e.target.closest('[data-history]');
      if (b) restoreHistory(b.dataset.history);
    });
    $('#history-clear').addEventListener('click', clearHistory);

    els.prompt.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        generate();
      }
    });

    // Настройки
    $('#pros-provider').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) setProvider(b.dataset.p);
    });
    $('#set-save').addEventListener('click', async () => {
      await STORE.set({ prosSettings: readSettings() });
      settingsDirty = false;
      setSettingsStatus(getActiveProvider(), t('set.saved'), 'ok');
      syncAiHelpVisibility();
    });
    $('#set-test').addEventListener('click', testConnection);
    // Изменение полей сбрасывает статус проверки соответствующего режима.
    ['#set-cloud-url', '#set-api-key', '#set-cloud-model'].forEach((sel) => {
      $(sel).addEventListener('input', () => {
        settingsDirty = true;
        clearSettingsStatus('cloud');
        syncAiHelpVisibility();
      });
    });
    ['#set-local-url', '#set-local-model', '#set-image-model'].forEach((sel) => {
      $(sel).addEventListener('input', () => {
        settingsDirty = true;
        clearSettingsStatus('local');
        syncAiHelpVisibility();
      });
    });

    // Отзывы
    bindStars();
    $('#review-send').addEventListener('click', sendReview);

    // Донат: кошелёк ЮMoney и окно «Помочь автору»
    $('#wallet-copy').addEventListener('click', () => copyWallet());
    $('#donate-mark').addEventListener('click', openDonateModal);

    // Кнопки внутри модальных окон (тело перерисовывается — делегирование)
    els.modalBody.addEventListener('click', async (e) => {
      /* --- Окно «Помочь автору» --- */
      const payBtn = e.target.closest('#donate-pay');
      if (payBtn) {
        openDonatePay();
        return;
      }
      const copyBtn = e.target.closest('#donate-copy-link');
      if (copyBtn) {
        await copyDonateLink(copyBtn);
        return;
      }
      const walletBtn = e.target.closest('#donate-wallet-copy');
      if (walletBtn) {
        await copyWallet(walletBtn, $('#donate-modal-status'));
        return;
      }

      /* --- Окно «Оценить расширение» --- */
      const starBtn = e.target.closest('[data-rate-star]');
      if (starBtn) {
        setRateRating(Number(starBtn.dataset.rateStar));
        return;
      }
      const rateBtn = e.target.closest('#rate-send');
      if (rateBtn) await sendRateModal();
    });

    // Счётчик символов в поле отзыва
    els.modalBody.addEventListener('input', (e) => {
      if (e.target.closest('#rate-comment')) updateRateCount();
    });

    // Админка
    bindAdminActions();
    $('#admin-export-chat').addEventListener('click', () => exportChatHistory('txt'));
    $('#admin-export-chat-json').addEventListener('click', () => exportChatHistory('json'));

    // Авто-поллинг чата: останавливаем таймер при уходе со вкладки браузера
    document.addEventListener('visibilitychange', () => syncChatPolling());

    // ESC: из развёрнутого вида — свернуть в капсулу;
    // из капсулы — скрыть панель; модалка закрывается всегда.
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !state.visible) return;
      if (!els.modal.hidden) closeModal();
      else if (state.collapsed) setVisible(false);
      else setCollapsed(true);
    });

    // Коррекция позиции и размеров при ресайзе окна браузера:
    // панель никогда не уходит за пределы экрана.
    window.addEventListener('resize', () => {
      state.w = clamp(state.w, MIN_W, Math.max(MIN_W, window.innerWidth));
      state.h = clamp(state.h, MIN_H, Math.max(MIN_H, window.innerHeight));
      applyGeometry();
      savePosition();
    });

    // Умная прокрутка колесом: внутри виджета колесо никогда не прокручивает
    // фоновый сайт. Сначала ищем внутреннюю область (результат, тело, модалка),
    // которую можно прокрутить в нужную сторону; если её нет или достигнута
    // граница — гасим событие, чтобы страница под окном не дёргалась.
    panel.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey) return; // Ctrl+колесо (масштаб) не трогаем
        const up = e.deltaY < 0;
        let node = e.target instanceof Element ? e.target : null;
        while (node && node !== panel) {
          const oy = getComputedStyle(node).overflowY;
          if (oy === 'auto' || oy === 'scroll') {
            const atTop = node.scrollTop <= 0;
            const atBottom =
              node.scrollTop + node.clientHeight >= node.scrollHeight - 1;
            if (up ? !atTop : !atBottom) return; // внутренняя область прокрутится сама
          }
          node = node.parentElement;
        }
        e.preventDefault();
        e.stopPropagation();
      },
      { passive: false }
    );

    bindDrag();
    bindResize();
    bindModalDrag();
    bindResultResizers();
  }

  /* =======================================================================
   * СИНХРОНИЗАЦИЯ МЕЖДУ ВКЛАДКАМИ
   * Любая вкладка читает состояние из chrome.storage.local и получает
   * обновления через storage.onChanged: авторизация, тема, позиция,
   * черновик промта и результат генерации.
   * ===================================================================== */
  function bindStorageSync() {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;

      // Авторизация: вход/выход в другой вкладке
      if (changes.prosUser) {
        state.user = changes.prosUser.newValue || null;
        if (state.user?.role === 'admin' && !state.adminToken) {
          send('PROS_ADMIN_CHECK').then((chk) => {
            if (chk?.ok && chk.adminToken) {
              state.adminToken = chk.adminToken;
            } else if (!chk?.ok) {
              state.user = null;
              state.adminToken = null;
              STORE.remove(['prosUser', 'prosAdminToken']);
            }
            renderAll();
            syncChatPolling();
          });
          return;
        }
        if (state.user?.role !== 'admin') state.adminToken = null;
        renderAll();
        syncChatPolling();
      }

      // Тема
      if (changes.prosTheme?.newValue && changes.prosTheme.newValue !== state.theme) {
        state.theme = changes.prosTheme.newValue;
        panel.dataset.theme = state.theme;
      }

      // Позиция и размер окна
      if (changes.prosPosition?.newValue) {
        const p = changes.prosPosition.newValue;
        if (p.x !== state.x || p.y !== state.y || p.w !== state.w || p.h !== state.h) {
          Object.assign(state, p);
          applyGeometry();
        }
      }

      // Черновик промта (не трогаем, если пользователь печатает)
      if (changes.prosPrompt && els.prompt) {
        const root = panel.getRootNode();
        if (root.activeElement !== els.prompt) {
          state.prompt = changes.prosPrompt.newValue || '';
          els.prompt.value = state.prompt;
        }
      }

      // Результат генерации (не трогаем, если пользователь правит поле руками)
      if (changes.prosResult && !state.loading) {
        const root = panel.getRootNode();
        if (root.activeElement !== els.result) {
          state.result = changes.prosResult.newValue || '';
          renderResult();
        }
      }

      // Язык интерфейса: переключение в другой вкладке
      if (changes.prosLang?.newValue) {
        const next = changes.prosLang.newValue === 'en' ? 'en' : 'ru';
        if (next !== I18N.lang()) I18N.setLang(next, { persist: false });
      }

      // Прошлый пользователь (быстрый вход)
      if (changes.prosLastUser) {
        state.lastUser = changes.prosLastUser.newValue || null;
        renderAll();
      }

      // История генераций
      if (changes.prosHistory) renderHistory();

      // Черновик промта для фото (не трогаем, если пользователь печатает)
      if (changes.prosImgPrompt) {
        const ta = $('#pros-img-prompt');
        if (ta && panel.getRootNode().activeElement !== ta) {
          state.imgPrompt = changes.prosImgPrompt.newValue || '';
          ta.value = state.imgPrompt;
        }
      }

      // Результаты генерации изображений
      if (changes.prosImgResults || changes.prosImgResultsBefore) {
        if (changes.prosImgResults) {
          state.imgResults = Array.isArray(changes.prosImgResults.newValue)
            ? changes.prosImgResults.newValue
            : [];
        }
        if (changes.prosImgResultsBefore) {
          state.imgResultsBefore = changes.prosImgResultsBefore.newValue || '';
        }
        if (state.imgResults.length) {
          renderImageResults(state.imgResults, state.imgResultsBefore);
        } else {
          const wrap = $('#pros-img-result');
          if (wrap) wrap.innerHTML = '';
        }
      }

      // Высота поля результата
      if (changes.prosResultHeight?.newValue) {
        const h = Number(changes.prosResultHeight.newValue);
        if (Number.isFinite(h) && h > 0 && h !== state.resultHeight) {
          applyResultHeight(h);
        }
      }

      // Настройки ИИ: если открыт экран настроек и пользователь не печатает
      if (changes.prosSettings && state.view === 'settings' && !settingsDirty) {
        const active = panel.getRootNode().activeElement;
        const editing = active && active.closest?.('.pros-view[data-view="settings"]');
        if (!editing) fillSettingsForm();
      }
    });
  }

  /* =======================================================================
   * СООБЩЕНИЯ ОТ BACKGROUND
   * ===================================================================== */
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!sender || sender.id !== chrome.runtime.id) return;
    if (!panel) {
      // Виджет ещё инициализируется после инъекции — запомним запрос на открытие
      if (msg?.type === 'PROS_OPEN' || msg?.type === 'PROS_TOGGLE') pendingOpen = true;
      return;
    }
    if (msg?.type === 'PROS_TOGGLE') setVisible(!state.visible);
    if (msg?.type === 'PROS_OPEN') {
      setCollapsed(false);
      setVisible(true);
    }
    if (msg?.type === 'PROS_NOTIFY_CLEAR') showBadge(false);
  });

  /* ---------- Старт ---------- */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();