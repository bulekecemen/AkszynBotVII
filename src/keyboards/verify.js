import { button, keyboard, urlButton } from './mainMenu.js';

function safeUrl(value) {
  const text = String(value ?? '').trim();
  return /^https?:\/\/[^\s]+$/i.test(text) ? text : '';
}

export function verifyKeyboard(cfg) {
  const rows = [];
  const join1Url = safeUrl(cfg.join1Url);
  const join2Url = safeUrl(cfg.join2Url);
  if (join1Url) rows.push([urlButton(`1️⃣ ${cfg.join1Name}`, join1Url)]);
  if (join2Url) rows.push([urlButton(`2️⃣ ${cfg.join2Name}`, join2Url)]);
  rows.push([button('✅ Saya Sudah Gabung', 'v:check')]);
  return keyboard(rows);
}

export function verifyPendingKeyboard() {
  return keyboard([[button('🔄 Cek Lagi', 'v:check')]]);
}
