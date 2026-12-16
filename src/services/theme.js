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
  return '🚧 <b>Toko sedang maintenance</b>\n<blockquote>Pembelian sementara dinonaktifkan. Silakan kembali beberapa saat lagi.</blockquote>';
}
