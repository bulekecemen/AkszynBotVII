import { config } from '../config.js';
import { getUserById } from '../db/users.js';
import {
  checkCaptcha,
  checkJoin,
  completeVerification,
  createCaptcha,
  needsVerification,
  verifyConfig,
} from '../services/verify.js';
import { verifyKeyboard, verifyPendingKeyboard } from '../keyboards/verify.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { answerCb, respondText } from '../ui/respond.js';
import { escapeHtml } from '../ui/format.js';
import { showMainMenu } from './menu.js';

function ensureVerify(session) {
  if (!session.verify) session.verify = { captcha: null, captchaOk: false, done: false };
  if (!session.verify.captcha && !session.verify.captchaOk) session.verify.captcha = createCaptcha();
  return session.verify;
}

export async function showVerification(ctx, user) {
  const session = ctx.session;
  const cfg = verifyConfig();
  const verify = ensureVerify(session);
  const lines = [
    '🔐 <b>Verifikasi User Baru</b>',
    `<blockquote>Gabung dulu ke channel/grup berikut:\n1️⃣ ${escapeHtml(cfg.join1Name)}${cfg.join1Id ? '' : ' (belum diatur admin)'}\n2️⃣ ${escapeHtml(cfg.join2Name)}${cfg.join2Id ? '' : ' (belum diatur admin)'}</blockquote>`,
    verify.captchaOk
      ? '✅ Captcha benar. Tekan <b>Saya Sudah Gabung</b> untuk cek keanggotaan.'
      : `Jawab pertanyaan ini dengan membalas angka:\n<b>${escapeHtml(verify.captcha.question)}</b>`,
  ];
  return respondText(ctx, { text: lines.join('\n'), keyboard: verifyKeyboard(cfg) });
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
    return ctx.reply('Terlalu banyak jawaban salah. Tunggu 10 detik lalu jawab soal baru.');
  }
  if (check.reason === 'expired') {
    verify.captcha = createCaptcha();
    return ctx.reply(`Soal baru: Berapa ${verify.captcha.a} + ${verify.captcha.b}?`);
  }
  return ctx.reply(`❌ Jawaban salah. Sisa kesempatan: ${check.remaining}\nSoal: Berapa ${verify.captcha.a} + ${verify.captcha.b}?`);
}

export async function handleVerifyCallback(ctx, session, user, parts) {
  if (parts[1] === 'check') {
    const verify = ensureVerify(session);
    if (!verify.captchaOk) {
      await answerCb(ctx, 'Jawab captcha dulu.', true);
      return respondText(ctx, {
        text: `Jawab dulu: Berapa ${verify.captcha.a} + ${verify.captcha.b}?`,
        keyboard: verifyKeyboard(verifyConfig()),
      });
    }
    await answerCb(ctx, 'Mengecek keanggotaan...');
    const join = await checkJoin(ctx.telegram, user.telegram_id);
    if (!cfgJoinOk(join)) {
      const cfg = verifyConfig();
      const missing = [!join.channel1Ok ? cfg.join1Name : null, !join.channel2Ok ? cfg.join2Name : null].filter(Boolean);
      return respondText(ctx, {
        text: `❌ Belum terdeteksi bergabung di: ${missing.map(escapeHtml).join(', ')}.\nGabung dulu lalu tekan <b>Cek Lagi</b>.`,
        keyboard: verifyKeyboard(cfg),
      });
    }
    // Simpan hasil check lalu tandai verified.
    completeVerification(user, verify, join);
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
