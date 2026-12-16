import { button, keyboard, urlButton } from './mainMenu.js';

export function verifyKeyboard(cfg) {
  const rows = [];
  if (cfg.join1Url) rows.push([urlButton(`1️⃣ ${cfg.join1Name}`, cfg.join1Url)]);
  if (cfg.join2Url) rows.push([urlButton(`2️⃣ ${cfg.join2Name}`, cfg.join2Url)]);
  rows.push([button('✅ Saya Sudah Gabung', 'v:check')]);
  return keyboard(rows);
}

export function verifyPendingKeyboard() {
  return keyboard([[button('🔄 Cek Lagi', 'v:check')]]);
}
