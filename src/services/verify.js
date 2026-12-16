import { config, isAdmin } from '../config.js';
import { getSetting } from '../db/settings.js';
import { markVerified } from '../db/users.js';

export function verifyConfig() {
  return {
    enabled: config.verifyEnabled,
    join1Id: getSetting('join1_id', config.join1Id) || '',
    join1Name: getSetting('join1_name', 'Channel 1') || 'Channel 1',
    join1Url: getSetting('join1_url', config.join1Url) || '',
    join2Id: getSetting('join2_id', config.join2Id) || '',
    join2Name: getSetting('join2_name', 'Grup/Channel 2') || 'Grup/Channel 2',
    join2Url: getSetting('join2_url', config.join2Url) || '',
    captchaExpireMins: config.captchaExpireMins,
  };
}

/** User baru wajib verifikasi bila VERIFY_ENABLED=true dan belum verified. */
export function needsVerification(user) {
  if (!config.verifyEnabled || !user) return false;
  if (isAdmin(user.telegram_id)) return false;
  return !user.verified_at;
}

// Tanpa karakter mirip (0/O/o, 1/I/l) agar mudah dibaca user.
const CAPTCHA_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const CAPTCHA_LENGTH = 5;

/** Buat captcha acak: angka dan huruf besar/kecil. */
export function createCaptcha() {
  let code = '';
  for (let i = 0; i < CAPTCHA_LENGTH; i += 1) {
    code += CAPTCHA_ALPHABET[Math.floor(Math.random() * CAPTCHA_ALPHABET.length)];
  }
  return {
    code,
    answer: code.toLowerCase(),
    expiresAt: Date.now() + config.captchaExpireMins * 60_000,
    wrong: 0,
    cooldownUntil: 0,
  };
}

/** Cek jawaban captcha dari teks user. */
export function checkCaptcha(verify, text) {
  if (!verify?.captcha) return { ok: false, reason: 'expired' };
  if (Date.now() < (verify.captcha.cooldownUntil || 0)) return { ok: false, reason: 'cooldown' };
  if (Date.now() > verify.captcha.expiresAt) {
    verify.captcha = createCaptcha();
    return { ok: false, reason: 'expired' };
  }
  const value = String(text || '').replace(/\s+/g, '').toLowerCase();
  if (value === String(verify.captcha.answer || '').toLowerCase()) {
    verify.captchaOk = true;
    return { ok: true };
  }
  verify.captcha.wrong = (verify.captcha.wrong || 0) + 1;
  if (verify.captcha.wrong >= 3) {
    verify.captcha = createCaptcha();
    verify.captcha.cooldownUntil = Date.now() + 10_000;
    return { ok: false, reason: 'cooldown' };
  }
  return { ok: false, reason: 'wrong', remaining: 3 - verify.captcha.wrong };
}

async function isMember(bot, chatId, telegramId) {
  if (!chatId) return true; // tujuan tidak diatur -> dianggap lolos
  try {
    const res = await bot.telegram.getChatMember(chatId, Number(telegramId));
    return ['member', 'administrator', 'creator'].includes(res?.status);
  } catch (err) {
    console.warn('[verify] getChatMember gagal:', err?.description || err?.message);
    return false;
  }
}

/** Cek keanggotaan kedua channel/grup via getChatMember. */
export async function checkJoin(bot, telegramId) {
  const cfg = verifyConfig();
  const channel1Ok = await isMember(bot, cfg.join1Id, telegramId);
  const channel2Ok = await isMember(bot, cfg.join2Id, telegramId);
  return { channel1Ok, channel2Ok };
}

export function completeVerification(user, verify, join) {
  const pass = markVerified(user.id, `captcha+join ${join.channel1Ok ? 1 : 0}${join.channel2Ok ? 1 : 0}`);
  verify.done = true;
  return pass;
}

const membershipCache = new Map();

export function clearMembershipCache(telegramId) {
  if (telegramId === undefined || telegramId === null) membershipCache.clear();
  else membershipCache.delete(String(telegramId));
}

/** Status anggota: true = masih gabung, false = keluar/dikeluarkan, null = tidak bisa dicek. */
async function activeMemberState(bot, chatId, telegramId) {
  if (!chatId) return true;
  try {
    const res = await bot.telegram.getChatMember(chatId, Number(telegramId));
    const status = String(res?.status || '').toLowerCase();
    if (['member', 'administrator', 'creator'].includes(status)) return true;
    if (['left', 'kicked'].includes(status)) return false;
    return null;
  } catch (err) {
    // Error API (mis. bot bukan admin) tidak dianggap keluar agar user tidak diblokir palsu.
    console.warn('[verify] cek anggota gagal:', err?.description || err?.message);
    return null;
  }
}

/** Cek ulang user yang sudah terverifikasi: bila keluar dari channel/grup, kembalikan daftar yang kurang. */
export async function checkActiveMembership(bot, telegramId, { force = false } = {}) {
  const key = String(telegramId);
  const cached = membershipCache.get(key);
  const ttl = cached?.ok ? 30_000 : 15_000;
  if (!force && cached && Date.now() - cached.at < ttl) return cached;
  const cfg = verifyConfig();
  const missing = [];
  if (cfg.join1Id) {
    const state = await activeMemberState(bot, cfg.join1Id, telegramId);
    if (state === false) missing.push(cfg.join1Name);
  }
  if (cfg.join2Id) {
    const state = await activeMemberState(bot, cfg.join2Id, telegramId);
    if (state === false) missing.push(cfg.join2Name);
  }
  const result = { ok: missing.length === 0, missing, at: Date.now() };
  membershipCache.set(key, result);
  return result;
}
