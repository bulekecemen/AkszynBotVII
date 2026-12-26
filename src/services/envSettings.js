import { config, getEnvDefault, applyConfigOverrides, clearConfigOverride, clearAllConfigOverrides, isConfigOverridden, maskSecret } from '../config.js';
import { getDb } from '../db/index.js';
import { setSetting, deleteSetting } from '../db/settings.js';
import { saveMarkup, recomputeSellAmounts } from './catalog.js';

const PREFIX = 'env:';

/**
 * Semua pengaturan env yang bisa diubah dari panel admin.
 * type: string | text | bool | int | number | list | enum | url | time | cron
 */
export const ENV_SCHEMA = [
  // Bot
  { env: 'BOT_TOKEN', key: 'botToken', section: 'Bot', label: 'Token bot', type: 'string', secret: true, restart: true },
  { env: 'BOT_USERNAME', key: 'botUsername', section: 'Bot', label: 'Username bot (tanpa @)' },
  { env: 'STORE_NAME', key: 'storeName', section: 'Bot', label: 'Nama toko default' },

  // Server & database
  { env: 'PORT', key: 'port', section: 'Server & Database', label: 'Port server', type: 'int', restart: true },
  { env: 'PUBLIC_URL', key: 'publicUrl', section: 'Server & Database', label: 'URL publik server', type: 'url' },
  { env: 'WEBHOOK_URL', key: 'webhookUrl', section: 'Server & Database', label: 'URL webhook bot', type: 'url', restart: true },
  { env: 'WEBHOOK_SECRET', key: 'webhookSecret', section: 'Server & Database', label: 'Secret webhook bot', secret: true, restart: true },
  { env: 'DB_PATH', key: 'dbPath', section: 'Server & Database', label: 'Lokasi file database', restart: true },
  { env: 'SQLITE_DRIVER', key: 'sqliteDriver', section: 'Server & Database', label: 'Driver SQLite', type: 'enum', options: ['', 'node', 'better'], restart: true },

  // Admin & backup
  { env: 'ADMIN_IDS', key: 'adminIds', section: 'Admin & Backup', label: 'ID admin (pisahkan koma)', type: 'list' },
  { env: 'OWNER_IDS', key: 'ownerIds', section: 'Admin & Backup', label: 'ID owner (hak penuh)', type: 'list' },
  { env: 'OPERATOR_IDS', key: 'operatorIds', section: 'Admin & Backup', label: 'ID operator', type: 'list' },
  { env: 'ADMIN_GROUP_ID', key: 'adminGroupId', section: 'Admin & Backup', label: 'ID grup admin' },
  { env: 'BACKUP_CHANNEL_ID', key: 'backupChannelId', section: 'Admin & Backup', label: 'ID channel backup' },
  { env: 'BACKUP_ENABLED', key: 'backupEnabled', section: 'Admin & Backup', label: 'Backup otomatis aktif', type: 'bool' },
  { env: 'BACKUP_CRON', key: 'backupCron', section: 'Admin & Backup', label: 'Jadwal backup (cron)', type: 'cron', restart: true },
  { env: 'BACKUP_KEEP_LAST', key: 'backupKeepLast', section: 'Admin & Backup', label: 'Simpan backup terakhir', type: 'int' },
  { env: 'BACKUP_ENCRYPT_PASSWORD', key: 'backupEncryptPassword', section: 'Admin & Backup', label: 'Password enkripsi backup', secret: true },

  // Operasional
  { env: 'DRY_RUN', key: 'dryRun', section: 'Operasional', label: 'Mode uji coba (DRY_RUN)', type: 'bool' },
  { env: 'MAINTENANCE_MODE', key: 'maintenanceMode', section: 'Operasional', label: 'Mode maintenance', type: 'bool' },
  { env: 'JAM_LAPORAN', key: 'jamLaporan', section: 'Operasional', label: 'Jam laporan harian', type: 'time' },
  { env: 'PAYMENT_MANUAL_INFO', key: 'manualPaymentInfo', section: 'Operasional', label: 'Info transfer manual', type: 'text' },
  { env: 'TZ', key: 'timezone', section: 'Operasional', label: 'Zona waktu', restart: true },
  { env: 'PAGE_SIZE', key: 'pageSize', section: 'Operasional', label: 'Item per halaman (1–10)', type: 'int' },
  { env: 'CATALOG_SYNC_INTERVAL_MS', key: 'syncIntervalMs', section: 'Operasional', label: 'Interval sync katalog (ms)', type: 'int', restart: true },

  // Provider
  { env: 'SEKALIPAY_API_URL', key: 'sekalipayApiUrl', section: 'Provider & QRIS', label: 'URL API SekaliPay', type: 'url' },
  { env: 'SEKALIPAY_API_KEY', key: 'sekalipayApiKey', section: 'Provider & QRIS', label: 'API key SekaliPay', secret: true },
  { env: 'SEKALIPAY_WEBHOOK_SECRET', key: 'sekalipayWebhookSecret', section: 'Provider & QRIS', label: 'Secret webhook SekaliPay', secret: true },
  { env: 'MERCHANT_API_KEY', key: 'merchantApiKey', section: 'Provider & QRIS', label: 'API key merchant', secret: true },
  { env: 'MERCHANT_SECRET_KEY', key: 'merchantSecretKey', section: 'Provider & QRIS', label: 'Secret merchant', secret: true },
  { env: 'DEPOSIT_MIN_ALERT', key: 'depositMinAlert', section: 'Provider & QRIS', label: 'Alert deposit minimum', type: 'int' },
  { env: 'PROVIDER_TIMEOUT_SECS', key: 'providerTimeoutSecs', section: 'Provider & QRIS', label: 'Timeout provider (detik)', type: 'int' },
  { env: 'MAX_RETRIES', key: 'maxRetries', section: 'Provider & QRIS', label: 'Maksimal retry provider', type: 'int' },
  { env: 'MARKUP_VALUE', key: 'markupValue', section: 'Provider & QRIS', label: 'Markup harga (%)', type: 'number' },
  { env: 'PAYMENT_AUTO_ENABLED', key: 'paymentAutoEnabled', section: 'Provider & QRIS', label: 'Pembayaran QRIS otomatis (saldo & order)', type: 'bool' },

  // Saldo
  { env: 'TOPUP_MIN', key: 'topupMin', section: 'Saldo', label: 'Minimal isi saldo', type: 'int' },
  { env: 'TOPUP_MAX', key: 'topupMax', section: 'Saldo', label: 'Maksimal isi saldo', type: 'int' },
  { env: 'TOPUP_TTL_HOURS', key: 'topupTtlHours', section: 'Saldo', label: 'Batas waktu bayar (jam)', type: 'int' },

  // Fitur
  { env: 'REFERRAL_ENABLED', key: 'referralEnabled', section: 'Fitur', label: 'Program referral', type: 'bool' },
  { env: 'REFERRAL_COMMISSION_PERCENT', key: 'referralCommissionPercent', section: 'Fitur', label: 'Komisi referral (%)', type: 'number' },
  { env: 'VOUCHER_ENABLED', key: 'voucherEnabled', section: 'Fitur', label: 'Voucher diskon', type: 'bool' },
  { env: 'TOPUP_BONUS_ENABLED', key: 'topupBonusEnabled', section: 'Fitur', label: 'Bonus isi saldo', type: 'bool' },
  { env: 'REVIEW_ENABLED', key: 'reviewEnabled', section: 'Fitur', label: 'Rating order', type: 'bool' },
  { env: 'REVIEW_CHANNEL_ID', key: 'reviewChannelId', section: 'Fitur', label: 'ID channel testimoni (-100... atau @username)' },
  { env: 'SPIN_ENABLED', key: 'spinEnabled', section: 'Fitur', label: 'Spin hadiah harian', type: 'bool' },
  { env: 'LEADERBOARD_ENABLED', key: 'leaderboardEnabled', section: 'Fitur', label: 'Leaderboard', type: 'bool' },
  { env: 'PROVIDER_FAILOVER_ENABLED', key: 'providerFailoverEnabled', section: 'Fitur', label: 'Failover provider', type: 'bool' },
  { env: 'RECEIPT_IMAGE_ENABLED', key: 'receiptImageEnabled', section: 'Fitur', label: 'Struk gambar', type: 'bool' },
  { env: 'RECEIPT_BUTTONS_ENABLED', key: 'receiptButtonsEnabled', section: 'Fitur', label: 'Tombol di struk', type: 'bool' },
  { env: 'MENU_THEME_ENABLED', key: 'menuThemeEnabled', section: 'Fitur', label: 'Tema menu dinamis', type: 'bool' },
  { env: 'LANG_TOGGLE_ENABLED', key: 'langToggleEnabled', section: 'Fitur', label: 'Pilihan bahasa', type: 'bool' },
  { env: 'DEFAULT_LANG', key: 'defaultLang', section: 'Fitur', label: 'Bahasa default', type: 'enum', options: ['id', 'en', 'jv', 'su', 'abs', 'max'] },

  // AI
  { env: 'AI_ASSISTANT_ENABLED', key: 'aiAssistantEnabled', section: 'Asisten AI', label: 'Asisten AI aktif', type: 'bool' },
  { env: 'AI_FREE_MODE', key: 'aiFreeMode', section: 'Asisten AI', label: 'Mode gratis', type: 'bool' },
  { env: 'AI_PROVIDER', key: 'aiProvider', section: 'Asisten AI', label: 'Provider AI (gemini = Google AI Studio)', type: 'enum', options: ['gemini', 'groq', 'openrouter', 'openai', 'anthropic'] },
  { env: 'AI_API_KEY', key: 'aiApiKey', section: 'Asisten AI', label: 'API key AI (Google AI Studio)', secret: true },
  { env: 'AI_MODEL', key: 'aiModel', section: 'Asisten AI', label: 'Model AI (kosong = default provider)' },
  { env: 'AI_THINKING_LEVEL', key: 'aiThinkingLevel', section: 'Asisten AI', label: 'Thinking level Gemini 3 (auto = paling hemat)', type: 'enum', options: ['auto', 'minimal', 'low', 'medium', 'high'] },
  { env: 'AI_TEMPERATURE', key: 'aiTemperature', section: 'Asisten AI', label: 'Temperature AI', type: 'number' },
  { env: 'AI_MAX_TOKENS', key: 'aiMaxTokens', section: 'Asisten AI', label: 'Maksimal token', type: 'int' },
  { env: 'AI_HISTORY_MESSAGES', key: 'aiHistoryMessages', section: 'Asisten AI', label: 'Riwayat percakapan', type: 'int' },
  { env: 'AI_RATE_LIMIT_SECS', key: 'aiRateLimitSecs', section: 'Asisten AI', label: 'Jeda tanya (detik)', type: 'int' },
  { env: 'TEXT_AI_FALLBACK', key: 'textAiFallback', section: 'Asisten AI', label: 'AI menjawab chat bebas', type: 'bool' },
  { env: 'AI_SYSTEM_PROMPT', key: 'aiSystemPrompt', section: 'Asisten AI', label: 'Prompt sistem AI', type: 'text' },

  // Jasa sosmed
  { env: 'SMM_PANEL_ENABLED', key: 'smmPanelEnabled', section: 'Jasa Sosmed', label: 'Jasa sosmed aktif', type: 'bool' },
  { env: 'SMM_PANEL_API_URL', key: 'smmPanelApiUrl', section: 'Jasa Sosmed', label: 'URL API Jasa sosmed', type: 'url' },
  { env: 'SMM_PANEL_API_KEY', key: 'smmPanelApiKey', section: 'Jasa Sosmed', label: 'API key Jasa sosmed', secret: true },
  { env: 'SMM_PANEL_SECRET_KEY', key: 'smmPanelSecretKey', section: 'Jasa Sosmed', label: 'Secret key Jasa sosmed', secret: true },
  { env: 'SMM_PANEL_ADMIN_ONLY', key: 'smmPanelAdminOnly', section: 'Jasa Sosmed', label: 'Hanya admin yang boleh memakai perintah Jasa sosmed', type: 'bool' },
  { env: 'SMM_PANEL_TIMEOUT_MS', key: 'smmPanelTimeoutMs', section: 'Jasa Sosmed', label: 'Timeout request Jasa sosmed (ms)', type: 'int' },
  { env: 'SMM_PANEL_PAYMENT_ENABLED', key: 'smmPanelPaymentEnabled', section: 'Jasa Sosmed', label: 'Potong saldo user untuk order Jasa sosmed', type: 'bool' },
  { env: 'SMM_PANEL_MARKUP_PERCENT', key: 'smmPanelMarkupPercent', section: 'Jasa Sosmed', label: 'Markup harga Jasa sosmed (%)', type: 'number' },
  { env: 'SMM_PANEL_CURRENCY_RATE', key: 'smmPanelCurrencyRate', section: 'Jasa Sosmed', label: 'Kurs harga panel ke Rupiah (1 = sudah Rupiah)', type: 'number' },
  { env: 'SMM_PANEL_PRICE_UNIT', key: 'smmPanelPriceUnit', section: 'Jasa Sosmed', label: 'Harga panel berlaku per jumlah (default 1000)', type: 'int' },
  { env: 'SMM_PANEL_ACTION_REFILL', key: 'smmPanelActionRefill', section: 'Jasa Sosmed', label: 'Action refill satu order' },
  { env: 'SMM_PANEL_ACTION_REFILL_MASS', key: 'smmPanelActionRefillMass', section: 'Jasa Sosmed', label: 'Action refill massal' },
  { env: 'SMM_PANEL_ACTION_CANCEL', key: 'smmPanelActionCancel', section: 'Jasa Sosmed', label: 'Action cancel satu order' },
  { env: 'SMM_PANEL_ACTION_CANCEL_MASS', key: 'smmPanelActionCancelMass', section: 'Jasa Sosmed', label: 'Action cancel massal' },
  { env: 'SMM_PANEL_ACTION_REFILL_STATUS', key: 'smmPanelActionRefillStatus', section: 'Jasa Sosmed', label: 'Action status refill' },
  { env: 'SMM_PANEL_ACTION_REFILL_STATUS_MASS', key: 'smmPanelActionRefillStatusMass', section: 'Jasa Sosmed', label: 'Action status refill massal' },
  { env: 'SMM_PANEL_FIELD_STATUS_ID', key: 'smmPanelFieldStatusId', section: 'Jasa Sosmed', label: 'Field ID untuk status order' },
  { env: 'SMM_PANEL_FIELD_ORDER_ID', key: 'smmPanelFieldOrderId', section: 'Jasa Sosmed', label: 'Field ID order untuk refill/cancel' },
  { env: 'SMM_PANEL_FIELD_ORDER_IDS', key: 'smmPanelFieldOrderIds', section: 'Jasa Sosmed', label: 'Field daftar ID order massal' },
  { env: 'SMM_PANEL_FIELD_REFILL_ID', key: 'smmPanelFieldRefillId', section: 'Jasa Sosmed', label: 'Field ID refill untuk status refill' },
  { env: 'SMM_PANEL_FIELD_REFILL_IDS', key: 'smmPanelFieldRefillIds', section: 'Jasa Sosmed', label: 'Field daftar ID refill massal' },

  // Verifikasi
  { env: 'VERIFY_ENABLED', key: 'verifyEnabled', section: 'Verifikasi', label: 'Verifikasi user baru', type: 'bool' },
  { env: 'JOIN_1_ID', key: 'join1Id', section: 'Verifikasi', label: 'ID channel/grup 1' },
  { env: 'JOIN_1_URL', key: 'join1Url', section: 'Verifikasi', label: 'URL channel/grup 1', type: 'url' },
  { env: 'JOIN_2_ID', key: 'join2Id', section: 'Verifikasi', label: 'ID channel/grup 2' },
  { env: 'JOIN_2_URL', key: 'join2Url', section: 'Verifikasi', label: 'URL channel/grup 2', type: 'url' },
  { env: 'CAPTCHA_EXPIRE_MINS', key: 'captchaExpireMins', section: 'Verifikasi', label: 'Masa berlaku captcha (menit)', type: 'int' },

  // Rust worker
  { env: 'USE_RUST_WORKER', key: 'useRustWorker', section: 'Rust Worker', label: 'Pakai Rust worker', type: 'bool', restart: true },
  { env: 'RUST_BIND_ADDR', key: 'rustBindAddr', section: 'Rust Worker', label: 'Alamat bind Rust worker', restart: true },
];

export const ENV_SECTIONS = [...new Set(ENV_SCHEMA.map((d) => d.section))];

export function sectionSlug(section) {
  return String(section).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function findDef(name) {
  return ENV_SCHEMA.find((d) => d.env === name || d.key === name) || null;
}

function defaultText(def) {
  const raw = getEnvDefault(def.key);
  if (Array.isArray(raw)) return raw.join(',');
  if (typeof raw === 'boolean') return raw ? 'true' : 'false';
  return raw === undefined || raw === null ? '' : String(raw);
}

/** Parse dan validasi nilai baru untuk satu pengaturan env. */
export function parseEnvValue(def, raw) {
  const text = String(raw ?? '').trim();
  if (def.type === 'bool') {
    if (/^(1|true|yes|on|ya|aktif)$/i.test(text)) return { ok: true, value: true, stored: 'true' };
    if (/^(0|false|no|off|tidak|nonaktif)$/i.test(text)) return { ok: true, value: false, stored: 'false' };
    return { ok: false, reason: 'Nilai harus true atau false.' };
  }
  if (def.type === 'int') {
    if (!/^-?\d+$/.test(text)) return { ok: false, reason: 'Nilai harus angka bulat.' };
    const n = Number(text);
    if (!Number.isSafeInteger(n)) return { ok: false, reason: 'Angka terlalu besar.' };
    if (def.key === 'pageSize' && (n < 1 || n > 10)) return { ok: false, reason: 'PAGE_SIZE harus 1–10.' };
    return { ok: true, value: n, stored: String(n) };
  }
  if (def.type === 'number') {
    const n = Number(text.replace(',', '.'));
    if (!text || !Number.isFinite(n)) return { ok: false, reason: 'Nilai harus angka.' };
    if (n < 0) return { ok: false, reason: 'Nilai tidak boleh negatif.' };
    return { ok: true, value: n, stored: String(n) };
  }
  if (def.type === 'list') {
    const list = text.split(/[,\s]+/).map((p) => p.trim()).filter(Boolean);
    if ((def.key === 'adminIds' || def.key === 'ownerIds') && !list.length) {
      return { ok: false, reason: 'Minimal satu ID harus diisi.' };
    }
    if (list.some((id) => !/^\d+$/.test(id))) return { ok: false, reason: 'ID harus angka Telegram user ID.' };
    return { ok: true, value: [...new Set(list)], stored: [...new Set(list)].join(',') };
  }
  if (def.type === 'enum') {
    const options = def.options || [];
    const value = text.toLowerCase();
    if (!options.includes(value)) return { ok: false, reason: `Pilihan: ${options.filter(Boolean).join(', ') || '(kosong)'}.` };
    return { ok: true, value, stored: value };
  }
  if (def.type === 'url') {
    if (text && !/^https?:\/\/[^\s]+$/i.test(text)) return { ok: false, reason: 'URL harus diawali http:// atau https://.' };
    return { ok: true, value: text.replace(/\/+$/, '') === text ? text : text.replace(/\/+$/, ''), stored: text };
  }
  if (def.type === 'time') {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) return { ok: false, reason: 'Format jam HH:MM, contoh 08:00.' };
    return { ok: true, value: text, stored: text };
  }
  if (def.type === 'cron') {
    if (text.split(/\s+/).length !== 5) return { ok: false, reason: 'Cron harus 5 bagian, contoh 0 3 * * *.' };
    return { ok: true, value: text, stored: text };
  }
  if (def.type === 'text') {
    if (text.length > 1000) return { ok: false, reason: 'Teks maksimal 1000 karakter.' };
    return { ok: true, value: text, stored: text };
  }
  if (text.length > 500) return { ok: false, reason: 'Nilai maksimal 500 karakter.' };
  return { ok: true, value: text, stored: text };
}

/** Nilai efektif untuk ditampilkan (rahasia selalu disamarkan). */
export function displayValue(def) {
  const value = config[def.key];
  if (def.secret) return maskSecret(value);
  if (Array.isArray(value)) return value.join(', ') || '(kosong)';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  const text = String(value ?? '');
  return text || '(kosong)';
}

export function shortDisplayValue(def, max = 28) {
  const text = displayValue(def);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function isOverridden(envName) {
  const def = findDef(envName);
  if (!def) return false;
  if (isConfigOverridden(def.key)) return true;
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(`${PREFIX}${def.env}`);
  return Boolean(row);
}

export function setEnvValue(envName, raw) {
  const def = findDef(envName);
  if (!def) return { ok: false, reason: 'Pengaturan env tidak dikenal.' };
  const parsed = parseEnvValue(def, raw);
  if (!parsed.ok) return parsed;
  setSetting(`${PREFIX}${def.env}`, parsed.stored);
  applyConfigOverrides({ [def.key]: parsed.value });
  if (def.key === 'markupValue') {
    saveMarkup(parsed.value);
    recomputeSellAmounts(parsed.value);
  }
  return { ok: true, def, value: parsed.value };
}

export function resetEnvValue(envName) {
  const def = findDef(envName);
  if (!def) return { ok: false, reason: 'Pengaturan env tidak dikenal.' };
  deleteSetting(`${PREFIX}${def.env}`);
  clearConfigOverride(def.key);
  if (def.key === 'markupValue') {
    deleteSetting('markup_value');
    deleteSetting('markup_mode');
    recomputeSellAmounts();
  }
  return { ok: true, def };
}

export function resetAllEnvValues() {
  getDb().prepare('DELETE FROM settings WHERE key LIKE ?').run(`${PREFIX}%`);
  clearAllConfigOverrides();
  return { ok: true };
}

export function envOverrideCount() {
  return getDb().prepare('SELECT COUNT(*) AS n FROM settings WHERE key LIKE ?').get(`${PREFIX}%`).n;
}

/** Muat override env dari database saat bot mulai. */
export function loadEnvValues() {
  const rows = getDb().prepare('SELECT key, value FROM settings WHERE key LIKE ?').all(`${PREFIX}%`);
  const map = {};
  for (const row of rows) {
    const envName = String(row.key).slice(PREFIX.length);
    const def = findDef(envName);
    if (!def) continue;
    const parsed = parseEnvValue(def, row.value);
    if (parsed.ok) map[def.key] = parsed.value;
  }
  applyConfigOverrides(map);
  return Object.keys(map).length;
}

export function entriesForSection(section) {
  return ENV_SCHEMA.filter((d) => d.section === section);
}

export { defaultText as envDefaultText };
