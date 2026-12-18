import { getSetting, setSetting } from '../db/settings.js';
import { getDb } from '../db/index.js';
import { config, clearAllConfigOverrides } from '../config.js';

export function storeName() {
  return getSetting('store_name', config.storeName) || config.storeName;
}

export function storeSettings() {
  return {
    storeName: storeName(),
    bannerActive: getSetting('banner_active', '1') === '1',
    bannerText: getSetting('banner_text', '') || '',
    bannerPhoto: getSetting('banner_menu_file_id', '') || '',
    announcement: getSetting('announcement', '') || '',
    supportContact: getSetting('support_contact', '') || '',
    about: getSetting('store_about', '') || '',
    menuPhoto: getSetting('menu_photo_file_id', '') || '',
    join1Url: getSetting('join1_url', config.join1Url) || '',
    join2Url: getSetting('join2_url', config.join2Url) || '',
    botUsername: getSetting('bot_username', config.botUsername) || '',
    maintenance: Boolean(config.maintenanceMode),
    receiptLogo: getSetting('receipt_logo', '') || '',
    receiptColor: getSetting('receipt_color', '#5b3df5') || '#5b3df5',
    receiptFooter: getSetting('receipt_footer', 'Terima kasih sudah berbelanja!') || 'Terima kasih sudah berbelanja!',
    archiveHideBuy: getSetting('receipt_archive_hide_buy', '1') === '1',
    publicUrlOverride: getSetting('public_url_override', '') || '',
  };
}

export function setStoreSetting(key, value) {
  return setSetting(key, value);
}

/** Status maintenance mengikuti pengaturan MAINTENANCE_MODE (env/panel), bukan nilai lama di DB. */
export function isMaintenance() {
  return Boolean(config.maintenanceMode);
}

/** Daftar override dari panel (kembalikan ke .env = hapus kunci ini). */
export const PANEL_KEYS = [
  'store_name', 'banner_active', 'banner_text', 'banner_menu_file_id', 'menu_photo_file_id', 'announcement',
  'support_contact', 'store_about', 'join1_url', 'join2_url', 'bot_username', 'maintenance_mode',
  'receipt_logo', 'receipt_color', 'receipt_footer', 'receipt_archive_hide_buy', 'public_url_override',
  'manual_payment_info', 'store_tagline',
];

export function resetPanelSettings() {
  const placeholders = PANEL_KEYS.map(() => '?').join(',');
  const db = getDb();
  db.prepare(`DELETE FROM settings WHERE key IN (${placeholders})`).run(...PANEL_KEYS);
  db.prepare("DELETE FROM settings WHERE key LIKE 'env:%'").run();
  clearAllConfigOverrides();
}
