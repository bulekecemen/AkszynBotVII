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

const MEMBER_STATUSES = ['member', 'administrator', 'creator'];

function urlUsername(url) {
  const m = String(url ?? '').trim().match(/^https?:\/\/(?:t\.me|telegram\.me)\/([A-Za-z][A-Za-z0-9_]{3,31})\/?$/i);
  return m ? `@${m[1]}` : '';
}

/** Kandidat chat untuk cek keanggotaan: ID dulu, lalu @username dari URL join publik. */
export function memberTargets(id, url) {
  const list = [];
  const raw = String(id ?? '').trim();
  if (raw) list.push(raw);
  const uname = urlUsername(url);
  if (uname && uname.toLowerCase() !== raw.toLowerCase()) list.push(uname);
  return list;
}

/**
 * Cek status anggota pada daftar chat kandidat.
 * state: 'member' | 'not_member' | 'unknown' (bot tidak bisa cek) | 'unconfigured' (tujuan kosong).
 */
export async function memberState(bot, targets, telegramId) {
  if (!targets.length) return { state: 'unconfigured', reason: '' };
  let sawNotMember = false;
  let lastError = '';
  for (const target of targets) {
    try {
      const res = await bot.telegram.getChatMember(target, Number(telegramId));
      const status = String(res?.status || '').toLowerCase();
      if (MEMBER_STATUSES.includes(status) || (status === 'restricted' && res?.is_member === true)) {
        return { state: 'member', target };
      }
      if (['left', 'kicked', 'restricted'].includes(status)) {
        sawNotMember = true;
        continue;
      }
      lastError = `status tidak dikenal: ${status || '-'}`;
    } catch (err) {
      lastError = err?.description || err?.message || String(err);
      console.warn(`[verify] getChatMember gagal chat=${target} user=${telegramId}: ${lastError}`);
    }
  }
  if (sawNotMember) return { state: 'not_member', target: targets[targets.length - 1] };
  return { state: 'unknown', reason: lastError };
}

async function joinItemState(bot, cfg, which, telegramId) {
  const targets = which === 1 ? memberTargets(cfg.join1Id, cfg.join1Url) : memberTargets(cfg.join2Id, cfg.join2Url);
  const res = await memberState(bot, targets, telegramId);
  if (res.state === 'unknown') {
    const name = which === 1 ? cfg.join1Name : cfg.join2Name;
    console.warn(`[verify] cek keanggotaan "${name}" tidak bisa dilakukan (${res.reason || '-'}); user ${telegramId} dilewati agar tidak terblokir. Periksa JOIN_${which}_ID dan pastikan bot admin di channel/grup.`);
  }
  return res;
}

/** Cek keanggotaan kedua channel/grup via getChatMember. Error API tidak memblokir user. */
export async function checkJoin(bot, telegramId) {
  const cfg = verifyConfig();
  const [s1, s2] = await Promise.all([
    joinItemState(bot, cfg, 1, telegramId),
    joinItemState(bot, cfg, 2, telegramId),
  ]);
  const pass = (s) => ['member', 'unconfigured', 'unknown'].includes(s.state);
  return {
    channel1Ok: pass(s1),
    channel2Ok: pass(s2),
    channel1State: s1.state,
    channel2State: s2.state,
  };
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
async function activeMemberState(bot, targets, telegramId) {
  const res = await memberState(bot, targets, telegramId);
  if (res.state === 'member') return true;
  if (res.state === 'not_member') return false;
  return null;
}

/** Cek ulang user yang sudah terverifikasi: bila keluar dari channel/grup, kembalikan daftar yang kurang. */
export async function checkActiveMembership(bot, telegramId, { force = false } = {}) {
  const key = String(telegramId);
  const cached = membershipCache.get(key);
  const ttl = cached?.ok ? 30_000 : 15_000;
  if (!force && cached && Date.now() - cached.at < ttl) return cached;
  const cfg = verifyConfig();
  const missing = [];
  const check = async (id, url, name) => {
    const targets = memberTargets(id, url);
    if (!targets.length) return;
    const state = await activeMemberState(bot, targets, telegramId);
    if (state === false) missing.push(name);
  };
  await check(cfg.join1Id, cfg.join1Url, cfg.join1Name);
  await check(cfg.join2Id, cfg.join2Url, cfg.join2Name);
  const result = { ok: missing.length === 0, missing, at: Date.now() };
  membershipCache.set(key, result);
  return result;
}
