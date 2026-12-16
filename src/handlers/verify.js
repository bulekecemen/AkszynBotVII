import { config, isAdmin } from '../config.js';
import { getUserById } from '../db/users.js';
import {
  checkActiveMembership,
  checkCaptcha,
  checkJoin,
  clearMembershipCache,
  completeVerification,
  createCaptcha,
  needsVerification,
  verifyConfig,
} from '../services/verify.js';
import { renderCaptchaImage } from '../services/captchaImage.js';
import { verifyKeyboard, verifyPendingKeyboard } from '../keyboards/verify.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { answerCb, respondPhoto, respondText } from '../ui/respond.js';
import { escapeHtml } from '../ui/format.js';
import { showMainMenu } from './menu.js';

function ensureVerify(session) {
  if (!session.verify) session.verify = { captcha: null, captchaOk: false, done: false };
  if (!session.verify.captcha && !session.verify.captchaOk) session.verify.captcha = createCaptcha();
  return session.verify;
}

function captchaInputHint(verify) {
  return 'Ketik kode pada gambar captcha. Huruf besar dan kecil dianggap sama.';
}

async function sendCaptcha(ctx, verify, captionPrefix = '') {
  const cfg = verifyConfig();
  const lines = [
    '🔐 <b>Verifikasi User Baru</b>',
    `<blockquote>Gabung dulu ke channel/grup berikut:\n1️⃣ ${escapeHtml(cfg.join1Name)}${cfg.join1Id ? '' : ' (belum diatur admin)'}\n2️⃣ ${escapeHtml(cfg.join2Name)}${cfg.join2Id ? '' : ' (belum diatur admin)'}</blockquote>`,
  ];
  if (captionPrefix) lines.push(captionPrefix);
  lines.push(captchaInputHint(verify));
  const image = renderCaptchaImage(verify.captcha.code);
  if (image) {
    try {
      return await respondPhoto(ctx, { source: image, filename: 'captcha.jpg' }, lines.join('\n'), verifyKeyboard(cfg), {
        retries: 1,
        timeoutMs: 10000,
        delayMs: 700,
        totalTimeoutMs: 22000,
      });
    } catch (err) {
      console.warn('[captcha] gagal kirim gambar, pakai kode teks:', err?.message || err);
    }
  }
  lines.push(`Kode: <b>${escapeHtml(verify.captcha.code)}</b>`);
  return respondText(ctx, { text: lines.join('\n'), keyboard: verifyKeyboard(cfg) });
}

/** User terverifikasi yang sudah keluar dari channel/grup wajib join lagi sebelum memakai bot. */
export async function requireMembership(ctx, user) {
  if (!config.verifyEnabled || !user?.telegram_id || isAdmin(user.telegram_id) || !user.verified_at) return true;
  const result = await checkActiveMembership(ctx.telegram, user.telegram_id);
  if (result.ok) return true;
  const cfg = verifyConfig();
  const names = result.missing.map(escapeHtml).join(', ');
  if (ctx.callbackQuery) await answerCb(ctx, 'Anda telah keluar dari channel. Harap join kembali.', true);
  await respondText(ctx, {
    text: [
      '⚠️ <b>Anda telah keluar dari channel/grup</b>',
      `<blockquote>Anda telah keluar dari ${names}. Harap join kembali untuk melakukan pembelian.</blockquote>`,
    ].join('\n'),
    keyboard: verifyKeyboard(cfg),
  });
  return false;
}

export async function showVerification(ctx, user) {
  const session = ctx.session;
  const cfg = verifyConfig();
  const verify = ensureVerify(session);
  if (verify.captchaOk) {
    const lines = [
      '🔐 <b>Verifikasi User Baru</b>',
      `<blockquote>Gabung dulu ke channel/grup berikut:\n1️⃣ ${escapeHtml(cfg.join1Name)}${cfg.join1Id ? '' : ' (belum diatur admin)'}\n2️⃣ ${escapeHtml(cfg.join2Name)}${cfg.join2Id ? '' : ' (belum diatur admin)'}</blockquote>`,
      '✅ Captcha benar. Tekan <b>Saya Sudah Gabung</b> untuk cek keanggotaan.',
    ];
    return respondText(ctx, { text: lines.join('\n'), keyboard: verifyKeyboard(cfg) });
  }
  return sendCaptcha(ctx, verify);
}

export async function handleVerifyText(ctx, user, text) {
  const session = ctx.session;
  const verify = ensureVerify(session);
  if (!needsVerification(user)) return showMainMenu(ctx);
  if (verify.captchaOk) {
    return showVerification(ctx, user);
  }
  const check = checkCaptcha(verify, text);
  if (check.ok) {
    session.verify = verify;
    return respondText(ctx, {
      text: `✅ Captcha benar. Sekarang pastikan Anda sudah bergabung di kedua channel/grup, lalu tekan <b>Saya Sudah Gabung</b>.`,
      keyboard: verifyKeyboard(verifyConfig()),
    });
  }
  if (check.reason === 'cooldown') {
    return sendCaptcha(ctx, verify, '❌ Terlalu banyak jawaban salah. Tunggu 10 detik lalu jawab kode baru.');
  }
  if (check.reason === 'expired') {
    return sendCaptcha(ctx, verify, '⏰ Captcha kadaluwarsa. Ini kode baru.');
  }
  return sendCaptcha(ctx, verify, `❌ Jawaban salah. Sisa kesempatan: ${check.remaining}`);
}

export async function handleVerifyCallback(ctx, session, user, parts) {
  if (parts[1] === 'check') {
    const verify = ensureVerify(session);
    // User baru wajib captcha dulu; user lama yang join ulang cukup cek keanggotaan.
    if (!user.verified_at && !verify.captchaOk) {
      await answerCb(ctx, 'Jawab captcha dulu.', true);
      return showVerification(ctx, user);
    }
    await answerCb(ctx, 'Mengecek keanggotaan...');
    clearMembershipCache(user.telegram_id);
    const join = await checkJoin(ctx.telegram, user.telegram_id);
    if (!cfgJoinOk(join)) {
      const cfg = verifyConfig();
      const missing = [!join.channel1Ok ? cfg.join1Name : null, !join.channel2Ok ? cfg.join2Name : null].filter(Boolean);
      return respondText(ctx, {
        text: `❌ Anda belum bergabung di: ${missing.map(escapeHtml).join(', ')}. Harap join kembali untuk melakukan pembelian.`,
        keyboard: verifyKeyboard(cfg),
      });
    }
    if (!user.verified_at) completeVerification(user, verify, join);
    const fresh = getUserById(user.id);
    ctx.state.user = fresh;
    const shown = await showMainMenu(ctx);
    return shown;
  }
  return answerCb(ctx);
}

function cfgJoinOk(join) {
  return join.channel1Ok && join.channel2Ok;
}

export { config, verifyPendingKeyboard, button, keyboard };
