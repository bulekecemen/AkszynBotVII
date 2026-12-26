import 'dotenv/config';

function str(value, fallback = '') {
  const text = String(value ?? '').trim();
  return text || fallback;
}

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function int(value, fallback) {
  return Math.trunc(num(value, fallback));
}

function bool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return /^(1|true|yes|on|ya|aktif)$/i.test(String(value).trim());
}

function idList(value) {
  return String(value || '')
    .split(/[,\s]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function trimSlash(url) {
  return String(url || '').replace(/\/+$/, '');
}

const SUPPORTED_LANGS = ['id', 'en', 'jv', 'su', 'abs', 'max'];

/** Model default Google AI Studio (Gemini API), tersedia di free tier. */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

/** Model default per provider; dipakai saat AI_MODEL kosong. */
export const DEFAULT_AI_MODELS = {
  gemini: DEFAULT_GEMINI_MODEL,
  groq: 'llama-3.3-70b-versatile',
  openrouter: 'meta-llama/llama-3.3-70b-instruct:free',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-haiku-latest',
};

/** Pilihan thinking level Gemini 3 (auto = level paling hemat sesuai model). */
export const AI_THINKING_LEVELS = ['auto', 'minimal', 'low', 'medium', 'high'];

function thinkingLevel(value) {
  const text = String(value || '').trim().toLowerCase();
  return AI_THINKING_LEVELS.includes(text) ? text : 'auto';
}

function langCode(value, fallback = 'id') {
  const code = String(value || '').trim().toLowerCase().split('-')[0];
  return SUPPORTED_LANGS.includes(code) ? code : fallback;
}

const baseAdminIds = idList(process.env.ADMIN_IDS);
const ownerIds = idList(process.env.OWNER_IDS);
const operatorIds = idList(process.env.OPERATOR_IDS);

/** Nilai default dari env saat boot. */
const envDefaults = {
  // Bot
  botToken: str(process.env.BOT_TOKEN),
  botUsername: str(process.env.BOT_USERNAME).replace(/^@/, ''),
  storeName: str(process.env.STORE_NAME, 'Topup Store'),

  // Server
  port: int(process.env.PORT, 3000),
  publicUrl: trimSlash(str(process.env.PUBLIC_URL)),
  webhookUrl: trimSlash(str(process.env.WEBHOOK_URL)),
  webhookSecret: str(process.env.WEBHOOK_SECRET),

  // Database
  dbPath: str(process.env.DB_PATH, 'data/bot.db'),
  sqliteDriver: str(process.env.SQLITE_DRIVER, '').toLowerCase(),

  // Admin & backup
  ownerIds,
  operatorIds,
  adminIds: [...new Set([...baseAdminIds, ...ownerIds, ...operatorIds])],
  adminGroupId: str(process.env.ADMIN_GROUP_ID, str(process.env.ADMIN_CHAT_ID)),
  backupChannelId: str(process.env.BACKUP_CHANNEL_ID),
  backupEnabled: bool(process.env.BACKUP_ENABLED, true),
  backupCron: str(process.env.BACKUP_CRON, '0 3 * * *'),
  backupKeepLast: Math.max(1, int(process.env.BACKUP_KEEP_LAST, 14)),
  backupEncryptPassword: str(process.env.BACKUP_ENCRYPT_PASSWORD),

  // Operasional
  dryRun: bool(process.env.DRY_RUN, false),
  maintenanceMode: bool(process.env.MAINTENANCE_MODE, false),
  jamLaporan: str(process.env.JAM_LAPORAN, '08:00'),
  manualPaymentInfo: str(
    process.env.PAYMENT_MANUAL_INFO,
    'Transfer ke rekening toko yang diberikan admin. Cantumkan nominal unik persis seperti tertera.',
  ),
  timezone: str(process.env.TZ, 'Asia/Jakarta'),
  pageSize: Math.max(1, Math.min(10, int(process.env.PAGE_SIZE, 8))),
  syncIntervalMs: Math.max(60_000, int(process.env.CATALOG_SYNC_INTERVAL_MS, 600_000)),

  // Provider SekaliPay (deposit modal owner)
  sekalipayApiUrl: trimSlash(
    str(process.env.SEKALIPAY_API_URL, str(process.env.SEKALIPAY_BASE_URL, 'https://sekalipay.com/api')),
  ),
  sekalipayApiKey: str(process.env.SEKALIPAY_API_KEY),
  sekalipayWebhookSecret: str(process.env.SEKALIPAY_WEBHOOK_SECRET),
  merchantApiKey: str(process.env.MERCHANT_API_KEY),
  merchantSecretKey: str(process.env.MERCHANT_SECRET_KEY),
  depositMinAlert: int(process.env.DEPOSIT_MIN_ALERT, 100_000),
  providerTimeoutSecs: Math.max(3, int(process.env.PROVIDER_TIMEOUT_SECS, 15)),
  maxRetries: Math.max(0, int(process.env.MAX_RETRIES, 5)),

  // Markup default dalam persen (bisa diubah dari panel admin)
  markupMode: 'percent',
  markupValue: Math.max(0, num(process.env.MARKUP_VALUE, 0)),

  // Saldo user
  topupMin: Math.max(1, int(process.env.TOPUP_MIN, 1000)),
  topupMax: Math.max(1, int(process.env.TOPUP_MAX, 5_000_000)),
  topupTtlHours: Math.max(1, int(process.env.TOPUP_TTL_HOURS, 24)),

  // Top-up saldo otomatis QRIS (opsional; memakai API key SekaliPay yang sama)
  paymentAutoEnabled: bool(process.env.PAYMENT_AUTO_ENABLED, false),

  // Fitur opsional (default mati)
  referralEnabled: bool(process.env.REFERRAL_ENABLED, false),
  referralCommissionPercent: Math.max(0, num(process.env.REFERRAL_COMMISSION_PERCENT, 2)),
  voucherEnabled: bool(process.env.VOUCHER_ENABLED, false),
  topupBonusEnabled: bool(process.env.TOPUP_BONUS_ENABLED, false),
  reviewEnabled: bool(process.env.REVIEW_ENABLED, false),
  reviewChannelId: str(process.env.REVIEW_CHANNEL_ID),
  spinEnabled: bool(process.env.SPIN_ENABLED, true),

  // Chat AI asisten (opsional)
  aiAssistantEnabled: bool(process.env.AI_ASSISTANT_ENABLED, true),
  aiFreeMode: bool(process.env.AI_FREE_MODE, true),
  aiProvider: str(process.env.AI_PROVIDER, 'gemini').toLowerCase(),
  aiApiKey: str(process.env.AI_API_KEY),
  aiModel: str(process.env.AI_MODEL),
  aiThinkingLevel: thinkingLevel(process.env.AI_THINKING_LEVEL),
  aiTemperature: num(process.env.AI_TEMPERATURE, 0.3),
  aiMaxTokens: Math.max(50, int(process.env.AI_MAX_TOKENS, 500)),
  aiHistoryMessages: Math.max(0, int(process.env.AI_HISTORY_MESSAGES, 6)),
  aiRateLimitSecs: Math.max(0, int(process.env.AI_RATE_LIMIT_SECS, 3)),
  textAiFallback: bool(process.env.TEXT_AI_FALLBACK, false),
  aiSystemPrompt: str(
    process.env.AI_SYSTEM_PROMPT,
    'Kamu asisten toko top-up Telegram. Jawab seputar toko dan cara memakai bot, bahasa Indonesia, singkat dan sopan; jangan menyebut modal/biaya provider; arahkan ke kontak bantuan di luar topik.',
  ),

  // Panel SMM Pusat Panel (opsional; default mati)
  smmPanelEnabled: bool(process.env.SMM_PANEL_ENABLED, false),
  smmPanelApiUrl: str(process.env.SMM_PANEL_API_URL, 'https://pusatpanelsmm.com/api/json.php'),
  smmPanelApiKey: str(process.env.SMM_PANEL_API_KEY),
  smmPanelSecretKey: str(process.env.SMM_PANEL_SECRET_KEY),
  smmPanelTimeoutMs: Math.max(1000, int(process.env.SMM_PANEL_TIMEOUT_MS, 30000)),
  smmPanelAdminOnly: bool(process.env.SMM_PANEL_ADMIN_ONLY, true),
  smmPanelPaymentEnabled: bool(process.env.SMM_PANEL_PAYMENT_ENABLED, true),
  smmPanelMarkupPercent: Math.max(0, num(process.env.SMM_PANEL_MARKUP_PERCENT, 0)),
  smmPanelCurrencyRate: Math.max(0, num(process.env.SMM_PANEL_CURRENCY_RATE, 1)),
  smmPanelPriceUnit: Math.max(1, num(process.env.SMM_PANEL_PRICE_UNIT, 1000)),
  smmPanelActionRefill: str(process.env.SMM_PANEL_ACTION_REFILL, 'refill'),
  smmPanelActionRefillMass: str(process.env.SMM_PANEL_ACTION_REFILL_MASS, 'refill'),
  smmPanelActionCancel: str(process.env.SMM_PANEL_ACTION_CANCEL, 'cancel'),
  smmPanelActionCancelMass: str(process.env.SMM_PANEL_ACTION_CANCEL_MASS, 'cancel'),
  smmPanelActionRefillStatus: str(process.env.SMM_PANEL_ACTION_REFILL_STATUS, 'refill_status'),
  smmPanelActionRefillStatusMass: str(process.env.SMM_PANEL_ACTION_REFILL_STATUS_MASS, 'refill_status'),
  smmPanelFieldStatusId: str(process.env.SMM_PANEL_FIELD_STATUS_ID, 'id'),
  smmPanelFieldOrderId: str(process.env.SMM_PANEL_FIELD_ORDER_ID, 'order'),
  smmPanelFieldOrderIds: str(process.env.SMM_PANEL_FIELD_ORDER_IDS, 'orders'),
  smmPanelFieldRefillId: str(process.env.SMM_PANEL_FIELD_REFILL_ID, 'refill'),
  smmPanelFieldRefillIds: str(process.env.SMM_PANEL_FIELD_REFILL_IDS, 'refills'),

  // Fitur bisnis, UX, keandalan (opsional)
  leaderboardEnabled: bool(process.env.LEADERBOARD_ENABLED, false),
  providerFailoverEnabled: bool(process.env.PROVIDER_FAILOVER_ENABLED, false),
  receiptImageEnabled: bool(process.env.RECEIPT_IMAGE_ENABLED, false),
  receiptButtonsEnabled: bool(process.env.RECEIPT_BUTTONS_ENABLED, true),
  menuThemeEnabled: bool(process.env.MENU_THEME_ENABLED, false),
  langToggleEnabled: bool(process.env.LANG_TOGGLE_ENABLED, false),
  defaultLang: langCode(process.env.DEFAULT_LANG),

  // Verifikasi user baru (opsional)
  verifyEnabled: bool(process.env.VERIFY_ENABLED, false),
  join1Id: str(process.env.JOIN_1_ID),
  join1Url: str(process.env.JOIN_1_URL),
  join2Id: str(process.env.JOIN_2_ID),
  join2Url: str(process.env.JOIN_2_URL),
  captchaExpireMins: Math.max(1, int(process.env.CAPTCHA_EXPIRE_MINS, 5)),

  // Rust worker (opsional)
  useRustWorker: bool(process.env.USE_RUST_WORKER, false),
  rustBindAddr: str(process.env.RUST_BIND_ADDR, '127.0.0.1:8080'),
};

/** Override dari panel admin (disimpan di tabel settings). */
const overrides = {};

/** ID grup contoh dari .env.example; dianggap belum diatur. */
export function isPlaceholderGroupId(value) {
  const text = String(value ?? '').trim();
  return text === '-1001234567890' || text === '1001234567890';
}

function resolve(key) {
  if (key === 'adminIds') {
    const base = Object.prototype.hasOwnProperty.call(overrides, 'adminIds') ? overrides.adminIds : baseAdminIds;
    return [...new Set([...base, ...resolve('ownerIds'), ...resolve('operatorIds')])];
  }
  const value = Object.prototype.hasOwnProperty.call(overrides, key) ? overrides[key] : envDefaults[key];
  if (key === 'adminGroupId' && isPlaceholderGroupId(value)) return '';
  return value;
}

export const config = {};
for (const key of Object.keys(envDefaults)) {
  Object.defineProperty(config, key, {
    enumerable: true,
    configurable: true,
    get() {
      return resolve(key);
    },
    set(value) {
      envDefaults[key] = value;
    },
  });
}

/** Terapkan override yang sudah di-parse ke config aktif. */
export function applyConfigOverrides(map = {}) {
  for (const [key, value] of Object.entries(map)) {
    if (Object.prototype.hasOwnProperty.call(envDefaults, key)) overrides[key] = value;
  }
}

export function clearConfigOverride(key) {
  delete overrides[key];
}

export function clearAllConfigOverrides() {
  for (const key of Object.keys(overrides)) delete overrides[key];
}

export function getEnvDefault(key) {
  return envDefaults[key];
}

export function isConfigOverridden(key) {
  return Object.prototype.hasOwnProperty.call(overrides, key);
}

export function isOwner(id) {
  return id !== undefined && id !== null && config.ownerIds.includes(String(id));
}

export function isOperator(id) {
  return id !== undefined && id !== null && config.operatorIds.includes(String(id));
}

export function isAdmin(id) {
  return id !== undefined && id !== null && config.adminIds.includes(String(id));
}

export function isAdminOrOperator(id) {
  return isAdmin(id) || isOperator(id);
}

export function qrisProviderName() {
  return 'sekalipay';
}

export function qrisApiKeyValue() {
  return config.sekalipayApiKey || '';
}

export function isAutoTopupEnabled() {
  return Boolean(config.paymentAutoEnabled && qrisProviderName() && qrisApiKeyValue());
}

export function isAiEnabled() {
  return Boolean(config.aiAssistantEnabled && config.aiApiKey);
}

/** Model Gemini 2.0 sudah dimatikan Google; arahkan ke penggantinya. */
const RETIRED_GEMINI_MODELS = {
  'gemini-2.0-flash': 'gemini-3.5-flash-lite',
  'gemini-2.0-flash-001': 'gemini-3.5-flash-lite',
  'gemini-2.0-flash-lite': 'gemini-3.5-flash-lite',
  'gemini-2.0-flash-lite-001': 'gemini-3.5-flash-lite',
};

/** Nama provider AI aktif untuk panel admin. */
export function aiProviderLabel() {
  if (config.aiProvider === 'groq') return 'Groq';
  if (config.aiProvider === 'openrouter') return 'OpenRouter';
  if (config.aiProvider === 'openai') return 'OpenAI';
  if (config.aiProvider === 'anthropic') return 'Anthropic';
  return 'Google AI Studio (Gemini)';
}

/** Provider AI yang dikenal; nilai lain diperlakukan sebagai gemini. */
export function activeAiProvider() {
  const provider = String(config.aiProvider || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(DEFAULT_AI_MODELS, provider) ? provider : 'gemini';
}

/** Model default untuk provider tertentu. */
export function defaultAiModel(provider = config.aiProvider) {
  const raw = String(provider || '').trim().toLowerCase();
  return DEFAULT_AI_MODELS[raw] || DEFAULT_GEMINI_MODEL;
}

/** Model AI aktif; AI_MODEL kosong = model default provider; nama Gemini 2.0 dipetakan ke pengganti. */
export function activeAiModel() {
  const provider = activeAiProvider();
  const model = String(config.aiModel || '').trim();
  const name = model || defaultAiModel(provider);
  if (provider !== 'gemini') return name;
  return RETIRED_GEMINI_MODELS[name] || name;
}

/** Validasi env wajib saat boot. Kembalikan daftar masalah. */
export function validateConfig() {
  const problems = [];
  if (!config.botToken) problems.push('BOT_TOKEN belum diisi. Ambil token dari @BotFather lalu simpan di .env.');
  if (!config.sekalipayApiKey) {
    problems.push('SEKALIPAY_API_KEY belum diisi. Isi API key reseller SekaliPay di .env.');
  }
  if (!config.adminIds.length) {
    problems.push('ADMIN_IDS / OWNER_IDS belum diisi. Isi minimal satu Telegram user ID admin di .env.');
  }
  return problems;
}

/** Masker nilai rahasia untuk log/debug. */
export function maskSecret(value) {
  const text = String(value || '');
  if (!text) return '(kosong)';
  if (text.length <= 4) return '••••';
  return `••••${text.slice(-4)}`;
}
