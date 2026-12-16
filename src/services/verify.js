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

/** Buat soal captcha angka sederhana (tanpa layanan eksternal). */
export function createCaptcha() {
  const a = 2 + Math.floor(Math.random() * 8);
  const b = 1 + Math.floor(Math.random() * 9);
  return {
    a,
    b,
    answer: a + b,
    question: `Berapa ${a} + ${b}?`,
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
  const value = Number(String(text).trim());
  if (value === verify.captcha.answer) {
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
