import { storeSettings, isMaintenance } from './settings.js';
import { listCategories } from '../db/catalog.js';
import { config } from '../config.js';

/** Data banner menu dinamis (foto, teks, pengumuman, kontak, maintenance). */
export function menuBanner() {
  const settings = storeSettings();
  return {
    photo: settings.bannerActive ? settings.menuPhoto || settings.bannerPhoto || null : settings.menuPhoto || null,
    bannerActive: settings.bannerActive,
    text: settings.bannerText,
    announcement: settings.announcement,
    supportContact: settings.supportContact,
    about: settings.about,
    storeName: settings.storeName,
    maintenance: isMaintenance(),
  };
}

/** Kategori beserta ikon dari DB (dipakai tombol menu dinamis). */
export function categoryMenuItems() {
  if (!config.menuThemeEnabled) return [];
  return listCategories(true).map((row) => ({
    key: row.key,
    name: row.name,
    icon: row.icon || '',
  }));
}

export function maintenanceBannerText() {
  return '🚧 <b>Sistem sedang dalam perbaikan maintenance</b>\n<blockquote>Perbaikan berlangsung sampai waktu yang tidak ditentukan. Silakan kembali lagi nanti.</blockquote>';
}
