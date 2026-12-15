import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

const DIR = path.resolve('data');
const FILE = path.join(DIR, 'settings.json');

// Nilai dari environment dipakai sebagai default. Disimpan agar tombol
// "Kembalikan ke .env" bisa memulihkan tanpa restart.
const ENV_DEFAULTS = {
  storeName: config.storeName,
  apiKey: config.apiKey,
  baseUrl: config.baseUrl,
  webhookSecret: config.webhookSecret,
  merchantApiKey: config.merchantApiKey,
  merchantSecretKey: config.merchantSecretKey,
  merchantBaseUrl: config.merchantBaseUrl,
  adminChatId: config.adminChatId,
  publicUrl: config.publicUrl,
  markupPercent: config.markupPercent,
  pageSize: config.pageSize,
};

// Kunci rahasia tidak pernah disalin dari .env ke data/settings.json.
// colon: nilai .env hanya dibaca langsung dari environment.
export const SECRET_KEYS = ['apiKey', 'webhookSecret', 'merchantApiKey', 'merchantSecretKey'];

// Bagian yang hanya dipakai tampilan bot.
const ui = {
  bannerEnabled: true,
  bannerText: '',
  storeDescription: '',
  bannerPhoto: '',
  announcement: '',
  supportContact: '',
};

function readFile() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeFile(data) {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(data, null, 2));
}

function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function applyToConfig(data) {
  const text = (key) => (typeof data[key] === 'string' ? data[key].trim() : '');
  const str = (key) => {
    const value = text(key);
    if (value) config[key] = value;
  };

  str('storeName');
  str('apiKey');
  str('baseUrl');
  str('webhookSecret');
  str('merchantApiKey');
  str('merchantSecretKey');
  str('merchantBaseUrl');
  str('adminChatId');
  str('publicUrl');

  if (data.baseUrl) config.baseUrl = String(data.baseUrl).replace(/\/+$/, '');
  if (data.merchantBaseUrl) config.merchantBaseUrl = String(data.merchantBaseUrl).replace(/\/+$/, '');

  config.markupPercent = clampNumber(data.markupPercent, config.markupPercent, 0, 1000);
  config.pageSize = Math.round(clampNumber(data.pageSize, config.pageSize, 1, 10));

  if (typeof data.bannerEnabled === 'boolean') ui.bannerEnabled = data.bannerEnabled;
  if (typeof data.bannerText === 'string') ui.bannerText = data.bannerText;
  if (typeof data.storeDescription === 'string') ui.storeDescription = data.storeDescription;
  if (typeof data.bannerPhoto === 'string') ui.bannerPhoto = data.bannerPhoto;
  if (typeof data.announcement === 'string') ui.announcement = data.announcement;
  if (typeof data.supportContact === 'string') ui.supportContact = data.supportContact;
}

/** Terapkan pengaturan tersimpan ke config saat start. */
export function applySettings() {
  const saved = readFile();
  if (Object.keys(saved).length) applyToConfig(saved);
  return true;
}

/** Nilai aktif untuk panel admin di bot. Nilai ini jangan ditampilkan mentah. */
export function currentSettings() {
  return {
    storeName: config.storeName,
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
    webhookSecret: config.webhookSecret,
    merchantApiKey: config.merchantApiKey,
    merchantSecretKey: config.merchantSecretKey,
    merchantBaseUrl: config.merchantBaseUrl,
    adminChatId: config.adminChatId,
    publicUrl: config.publicUrl,
    markupPercent: config.markupPercent,
    pageSize: config.pageSize,
    ...ui,
  };
}

/**
 * Simpan pengaturan dari panel admin bot. Secret hanya ditulis bila admin
 * mengetiknya di formulir. Kolom secret yang kosong memakai nilai .env,
 * jadi nilai .env tidak pernah disalin ke data/settings.json.
 */
export function saveSettings(input = {}) {
  const prev = { ...currentSettings() };
  const pick = (key) => (typeof input[key] === 'string' ? input[key].trim() : '');
  const plain = (key) => pick(key);

  const next = {
    storeName: plain('storeName') || ENV_DEFAULTS.storeName,
    baseUrl: plain('baseUrl') || ENV_DEFAULTS.baseUrl,
    merchantBaseUrl: plain('merchantBaseUrl') || ENV_DEFAULTS.merchantBaseUrl,
    adminChatId: plain('adminChatId'),
    publicUrl: plain('publicUrl'),
    markupPercent: clampNumber(input.markupPercent, prev.markupPercent, 0, 1000),
    pageSize: Math.round(clampNumber(input.pageSize, prev.pageSize, 1, 10)),
    bannerEnabled: Boolean(input.bannerEnabled),
    bannerText: plain('bannerText').slice(0, 300),
    storeDescription: plain('storeDescription').slice(0, 500),
    bannerPhoto: plain('bannerPhoto').slice(0, 500),
    announcement: plain('announcement').slice(0, 300),
    supportContact: plain('supportContact').slice(0, 100),
  };

  const fromEnv = [];
  for (const key of SECRET_KEYS) {
    const typed = plain(key);
    if (typed) {
      next[key] = typed;
    } else {
      fromEnv.push(key);
    }
  }

  // Kembalikan dulu ke nilai .env, lalu timpa dengan nilai yang tersimpan.
  // Ini membuat secret yang dikosongkan langsung memakai nilai .env lagi.
  Object.assign(config, ENV_DEFAULTS);
  writeFile(next);
  applyToConfig(next);
  return { ...next, fromEnv };
}

/** Ubah satu kolom dari panel admin bot, tanpa menghapus kolom lain. */
export function updateSetting(key, value) {
  const s = currentSettings();
  const input = {
    storeName: s.storeName,
    baseUrl: s.baseUrl,
    merchantBaseUrl: s.merchantBaseUrl,
    adminChatId: s.adminChatId,
    publicUrl: s.publicUrl,
    markupPercent: s.markupPercent,
    pageSize: s.pageSize,
    bannerEnabled: s.bannerEnabled,
    bannerText: s.bannerText,
    storeDescription: s.storeDescription,
    bannerPhoto: s.bannerPhoto,
    announcement: s.announcement,
    supportContact: s.supportContact,
  };

  if (key === 'bannerEnabled') input.bannerEnabled = Boolean(value);
  else input[key] = value;

  return saveSettings(input);
}

/** Kunci rahasia yang saat ini berasal dari .env, bukan dari file. */
export function secretSources() {
  const saved = readFile();
  const result = {};
  for (const key of SECRET_KEYS) {
    result[key] = typeof saved[key] === 'string' && saved[key].trim() ? 'file' : 'env';
  }
  return result;
}

/** Hapus pengaturan tersimpan dan kembali ke nilai .env. */
export function resetSettings() {
  try {
    fs.rmSync(FILE, { force: true });
  } catch {
    /* file sudah tidak ada */
  }

  Object.assign(config, ENV_DEFAULTS);
  ui.bannerEnabled = true;
  ui.bannerText = '';
  ui.storeDescription = '';
  ui.bannerPhoto = '';
  ui.announcement = '';
  ui.supportContact = '';
  return currentSettings();
}

/** Teks bagian "Tentang" di menu utama bot. */
export function storeDescription() {
  return String(ui.storeDescription || '').trim();
}

/** Data banner untuk menu utama bot. */
export function bannerView() {
  if (!ui.bannerEnabled) return null;
  const text = String(ui.bannerText || '').trim();
  const photo = String(ui.bannerPhoto || '').trim();
  const announcement = String(ui.announcement || '').trim();
  const supportContact = String(ui.supportContact || '').trim();
  if (!text && !photo && !announcement && !supportContact) return null;
  return { text, photo, announcement, supportContact };
}

export function maskValue(value) {
  const text = String(value || '');
  if (!text) return '';
  if (text.length <= 4) return '••••';
  return `••••${text.slice(-4)}`;
}

export function settingsFile() {
  return FILE;
}
