import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import path from 'node:path';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import { Telegraf } from 'telegraf';
import { config, validateConfig, isAdmin, isAiEnabled } from './config.js';
import { loadEnvValues } from './services/envSettings.js';
import { ensureUser, getUserById } from './db/users.js';
import { closeDb } from './db/index.js';
import { setSetting } from './db/settings.js';
import { sessionMiddleware, resetSession } from './middlewares/session.js';
import { rateLimitMiddleware } from './middlewares/rateLimit.js';
import { isAdminCtx } from './middlewares/adminGuard.js';
import { bindBot, notifyAdmin } from './services/notify.js';
import { isAmbiguousNetError } from './services/netRetry.js';
import { needsVerification } from './services/verify.js';
import { catalogStatus, startCatalogSync, syncCatalog } from './services/catalog.js';
import { refreshDeposit } from './services/deposit.js';
import { expireStaleOrders, pollProcessingOrders, finalizeRustJobs, processWaitingBalanceOrders } from './services/orders.js';
import { expireTopups } from './services/topup.js';
import { runDueBroadcasts } from './services/broadcast.js';
import { startBackupSchedule } from './services/backup.js';
import { createExpressApp } from './webhook.js';
import { answerCb, respondText } from './ui/respond.js';
import { escapeHtml, truncate } from './ui/format.js';
import { button, keyboard } from './keyboards/mainMenu.js';
import { registerStart } from './handlers/start.js';
import { showMainMenu, showMaintenanceOnly } from './handlers/menu.js';
import { isMaintenance } from './services/settings.js';
import { promptSearch, runSearch, handleSearchCallback } from './handlers/search.js';
import { handleCatalogCallback } from './handlers/catalog.js';
import { showHistory, showOrderByInput, handleHistoryCallback } from './handlers/order.js';
import { handleBuyCallback, handleBuyText, handleOrderPhoto, handleVoucherText } from './scenes/buyWizard.js';
import { handleBalanceCb, handleBalancePhoto, handleBalanceText, showBalance } from './handlers/balance.js';
import { showNokos } from './handlers/nokos.js';
import { showGuide, handleGuideCallback } from './handlers/panduan.js';
import { showId } from './handlers/id.js';
import { handleCancel } from './handlers/cancel.js';
import { showReferral, handleReferralCallback } from './handlers/referral.js';
import { handleReviewCallback, handleReviewCommentText } from './handlers/review.js';
import { showSpin, handleSpinCallback } from './handlers/spin.js';
import { pollQrisOrders, pollQrisTopups } from './services/gateway/qris.js';
import { openAiChat, handleAiText, handleAiCallback } from './handlers/aiChat.js';
import { showLeaderboard, handleLeaderboardCallback } from './handlers/leaderboard.js';
import { showLangMenu, handleLangCallback } from './handlers/lang.js';
import { showVerification, handleVerifyText, handleVerifyCallback, requireMembership } from './handlers/verify.js';
import {
  handleAdminCallback,
  handleAdminText,
  handleAdminPhoto,
  showAdminPanel,
} from './handlers/admin/dashboard.js';
import { handleAddSaldoCommand } from './scenes/adminBalance.js';
import { startDailyReport } from './handlers/admin/reportAdmin.js';
import { handleSmmCallback, handleSmmCommand, handleSmmText } from './handlers/smmPanel.js';
import { pollSmmAutoPayments } from './services/smmAutoPay.js';

const COMMANDS = [
  { command: 'start', description: 'Mulai & buka katalog' },
  { command: 'menu', description: 'Menu utama' },
  { command: 'search', description: 'Cari layanan' },
  { command: 'nokos', description: 'Nomor virtual & OTP' },
  { command: 'panduan', description: 'Panduan & FAQ' },
  { command: 'saldo', description: 'Saldo, level member & isi saldo' },
  { command: 'deposit', description: 'Saldo & isi saldo' },
  { command: 'riwayat', description: 'Riwayat pesanan' },
  { command: 'history', description: 'Riwayat pesanan' },
  { command: 'order', description: 'Detail order: /order <id>' },
  { command: 'spin', description: 'Spin hadiah harian' },
  { command: 'ref', description: 'Link referral & komisi' },
  { command: 'id', description: 'Info akun Anda' },
  { command: 'cancel', description: 'Batalkan proses berjalan' },
];

const SMM_COMMANDS = [
  { command: 'panel', description: 'Menu Jasa sosmed' },
  { command: 'panelsaldo', description: 'Profil & saldo Jasa sosmed' },
  { command: 'layanan', description: 'Daftar layanan Jasa sosmed' },
  { command: 'smmorder', description: 'Order Jasa sosmed' },
  { command: 'orderkomentar', description: 'Order custom comments Jasa sosmed' },
  { command: 'status', description: 'Status order Jasa sosmed' },
  { command: 'refill', description: 'Refill order Jasa sosmed' },
  { command: 'refillmassal', description: 'Refill massal Jasa sosmed' },
  { command: 'smmcancel', description: 'Cancel order Jasa sosmed' },
  { command: 'cancelmassal', description: 'Cancel massal Jasa sosmed' },
  { command: 'refillstatus', description: 'Status refill Jasa sosmed' },
  { command: 'refillstatusmassal', description: 'Status refill massal Jasa sosmed' },
  { command: 'batal', description: 'Batalkan wizard Jasa sosmed' },
];

async function guard(ctx, fn) {
  const user = ctx.state.user;
  if (!user) return undefined;
  if (needsVerification(user)) return showVerification(ctx, user);
  if (!(await requireMembership(ctx, user))) return undefined;
  return fn(user);
}

export function createBot() {
  // Tanpa keep-alive: koneksi idle di jaringan seluler/Termux bisa diputus diam-diam,
  // lalu request upload (sendPhoto) memakai socket mati dan gagal "socket hang up".
  const telegramAgent = new https.Agent({ keepAlive: false, timeout: 60_000 });
  // handlerTimeout dinaikkan agar kirim gambar yang lambat di jaringan HP tidak memicu
  // TimeoutError fatal dari Telegraf sebelum fallback selesai.
  const bot = new Telegraf(config.botToken, { telegram: { agent: telegramAgent }, handlerTimeout: 150000 });
  bindBot(bot);
  bot.use(sessionMiddleware());
  bot.use(async (ctx, next) => {
    if (ctx.from && !ctx.from.is_bot) ctx.state.user = ensureUser(ctx.from);
    return next();
  });
  bot.use(rateLimitMiddleware());

  registerStart(bot);

  // Saat maintenance, semua tombol dan pesan user biasa tidak dapat ditekan:
  // setiap update dari non-admin dijawab dengan teks maintenance saja.
  bot.use(async (ctx, next) => {
    if (!isMaintenance()) return next();
    if (isAdmin(ctx.from?.id ?? ctx.chat?.id)) return next();
    if (ctx.callbackQuery) {
      await answerCb(ctx, 'Sistem sedang dalam perbaikan maintenance.', true);
      return showMaintenanceOnly(ctx);
    }
    if (ctx.message) return showMaintenanceOnly(ctx);
    return next();
  });

  bot.command('search', (ctx) =>
    guard(ctx, () => promptSearch(ctx, ctx.session, 'semua')),
  );
  bot.command('nokos', (ctx) => guard(ctx, (user) => showNokos(ctx, user)));
  bot.command('panduan', (ctx) => showGuide(ctx));
  bot.command('saldo', (ctx) => guard(ctx, (user) => showBalance(ctx, user)));
  bot.command('deposit', (ctx) => guard(ctx, (user) => showBalance(ctx, user)));
  bot.command('riwayat', (ctx) => guard(ctx, (user) => showHistory(ctx, user)));
  bot.command('history', (ctx) => guard(ctx, (user) => showHistory(ctx, user)));
  bot.command('order', (ctx) => guard(ctx, (user) => showOrderByInput(ctx, user, ctx.message?.text?.split(/\s+/)[1])));
  bot.command('spin', (ctx) => guard(ctx, (user) => showSpin(ctx, user)));
  bot.command('ref', (ctx) => guard(ctx, (user) => showReferral(ctx, user)));
  bot.command('id', (ctx) => guard(ctx, (user) => showId(ctx, user)));
  bot.command('cancel', (ctx) => handleCancel(ctx, ctx.state.user, ctx.session));
  bot.command('lang', (ctx) => showLangMenu(ctx));
  bot.command('referral', (ctx) => guard(ctx, (user) => showReferral(ctx, user)));
  bot.command('ai', (ctx) => guard(ctx, () => openAiChat(ctx, ctx.session)));
  bot.command('admin', (ctx) => {
    if (!isAdmin(ctx.from?.id)) return ctx.reply('⛔ Perintah ini khusus admin toko.');
    return showAdminPanel(ctx);
  });
  bot.command('addsaldo', (ctx) => {
    if (!isAdmin(ctx.from?.id)) return ctx.reply('⛔ Perintah ini khusus admin toko.');
    return handleAddSaldoCommand(ctx);
  });

  // Panel SMM: nama perintah yang sudah dipakai bot toko (/menu, /saldo, /order, /cancel)
  // tidak diubah. Semua akses dan kredensial dicek di handler.
  const registerSmm = (names, action) => {
    for (const name of names) bot.command(name, (ctx) => handleSmmCommand(ctx, ctx.session, action));
  };
  registerSmm(['panel', 'smm'], 'menu');
  registerSmm(['panelsaldo', 'saldopanel', 'smmsaldo'], 'profile');
  registerSmm(['layanan', 'smmlayanan'], 'services');
  registerSmm(['smmorder'], 'order');
  registerSmm(['orderkomentar', 'smmorderkomentar'], 'ordercomments');
  registerSmm(['status', 'smmstatus'], 'status');
  registerSmm(['refill', 'smmrefill'], 'refill');
  registerSmm(['refillmassal', 'smmrefillmassal'], 'refillmass');
  registerSmm(['smmcancel'], 'cancel');
  registerSmm(['cancelmassal', 'smmcancelmassal'], 'cancelmass');
  registerSmm(['refillstatus', 'smmrefillstatus'], 'refillstatus');
  registerSmm(['refillstatusmassal', 'smmrefillstatusmassal'], 'refillstatusmass');
  registerSmm(['batal', 'smmbatal'], 'cancelwizard');

  bot.on('callback_query', async (ctx) => {
    try {
      const data = ctx.callbackQuery?.data || '';
      const [ns] = data.split(':');
      const session = ctx.session;
      const user = ctx.state.user;
      if (!user) return answerCb(ctx);

      if (ns === 'noop') return answerCb(ctx);
      if (ns === 'v') return await handleVerifyCallback(ctx, session, user, data.split(':'));
      if (ns === 'adm') {
        if (!isAdminCtx(ctx)) return answerCb(ctx, 'Panel ini khusus admin toko.', true);
        return await handleAdminCallback(ctx, session, data.split(':').slice(1));
      }
      // Tombol pengguna membatalkan prompt admin & prompt teks user yang masih menggantung.
      // Handler tombol yang memang butuh input (mis. bal:custom, cari, ai:open) mengisi ulang session.awaiting.
      if (ns !== 'noop') {
        session.admin = null;
        session.awaiting = null;
        // Tombol pembayaran Jasa sosmed butuh wizard aktif di session.
        const keepSmm = ns === 'smm' && ['pay', 'pc', 'qris', 'dep'].includes(data.split(':')[1]);
        if (!keepSmm) session.smm = null;
      }
      if (needsVerification(user)) {
        await answerCb(ctx, 'Verifikasi dulu.', true);
        return showVerification(ctx, user);
      }
      if (ns !== 'v' && !(await requireMembership(ctx, user))) return undefined;
      if (ns === 'm' || ns === 'menu') {
        await answerCb(ctx);
        return showMainMenu(ctx);
      }
      if (['cat', 'f', 'svc', 'nav', 'cari', 'page'].includes(ns)) return await handleCatalogCallback(ctx, session, user, data.split(':'), ns);
      if (ns === 'search') return await handleSearchCallback(ctx, session, data.split(':'));
      if (['b', 'pay', 'order', 'voucher'].includes(ns)) return await handleBuyCallback(ctx, session, user, ns, data.split(':'));
      if (ns === 'bal') return await handleBalanceCb(ctx, session, user, data.split(':'));
      if (ns === 'hist') return await handleHistoryCallback(ctx, session, user, data.split(':'));
      if (ns === 'panduan') return await handleGuideCallback(ctx);
      if (ns === 'smm') return await handleSmmCallback(ctx, session, data.split(':'));
      if (ns === 'ref') return await handleReferralCallback(ctx, user, data.split(':'));
      if (ns === 'rev') return await handleReviewCallback(ctx, user, data.split(':'));
      if (ns === 'spin') return await handleSpinCallback(ctx, session, user, data.split(':'));
      if (ns === 'ai') return await handleAiCallback(ctx, session, data.split(':'));
      if (ns === 'lb') return await handleLeaderboardCallback(ctx, user, data.split(':'));
      if (ns === 'lang') return await handleLangCallback(ctx, user, data.split(':'));
      return answerCb(ctx);
    } catch (err) {
      console.error('[bot] callback error:', err);
      await notifyAdmin(`⚠️ <b>Callback error</b>\n${escapeHtml(err.message || '')}`);
      return answerCb(ctx, 'Terjadi kesalahan. Coba lagi.', true);
    }
  });

  bot.on('text', async (ctx) => {
    try {
      const raw = ctx.message?.text || '';
      if (raw.startsWith('/')) return undefined; // command tak dikenal ditangani di bawah
      const text = raw.trim();
      const session = ctx.session;
      const user = ctx.state.user;
      if (!user) return undefined;

      if (session.awaiting === 'smm') return await handleSmmText(ctx, session, user, text);
      if (needsVerification(user) && !isAdmin(user.telegram_id)) return await handleVerifyText(ctx, user, text);
      if (!(await requireMembership(ctx, user))) return undefined;
      // Alur belanja & input pengguna didahulukan dari prompt admin yang tersisa.
      if (session.awaiting === 'ai') {
        session.awaiting = null;
        return await handleAiText(ctx, session, user, text);
      }
      if (session.awaiting === 'search') return await runSearch(ctx, session, text);
      if (session.awaiting === 'voucher') return await handleVoucherText(ctx, session, user, text);
      if (session.awaiting === 'review_comment') return await handleReviewCommentText(ctx, session, user, text);
      if (session.awaiting === 'topup_amount' || session.awaiting === 'topup_auto_amount') {
        return await handleBalanceText(ctx, session, user, text);
      }
      if (session.flow?.type === 'buy') return await handleBuyText(ctx, session, user, text);
      if (session.admin?.action) {
        const handled = await handleAdminText(ctx, session, session.admin, text);
        if (handled !== false) return handled;
      }
      if (config.textAiFallback && isAiEnabled()) return await handleAiText(ctx, session, user, text);
      return respondText(ctx, {
        text: 'Ketik /start untuk membuka menu utama.',
        keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]),
      });
    } catch (err) {
      console.error('[bot] text error:', err);
      await notifyAdmin(`⚠️ <b>Error</b>\n${escapeHtml(err.message || '')}`);
      return respondText(ctx, { text: 'Terjadi kesalahan. Ketik /start untuk memulai lagi.' });
    }
  });

  bot.on('photo', async (ctx) => {
    try {
      const session = ctx.session;
      const user = ctx.state.user;
      if (isAdmin(ctx.from?.id) && session.admin?.action) {
        const handled = await handleAdminPhoto(ctx, session, session.admin);
        if (handled) return;
        return undefined;
      }
      if (user && needsVerification(user) && !isAdmin(user.telegram_id)) return await showVerification(ctx, user);
      if (user && !(await requireMembership(ctx, user))) return undefined;
      if (await handleBalancePhoto(ctx, session)) return;
      if (user && (await handleOrderPhoto(ctx, session))) return;
      if (user) {
        return respondText(ctx, { text: 'Foto diterima. Untuk bukti transfer order, tekan 📎 Kirim Bukti Transfer di pesan order. Untuk isi saldo, buka menu Isi Saldo lalu tekan 📎 Bukti.', keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
      }
      return undefined;
    } catch (err) {
      console.error('[bot] photo error:', err);
      return respondText(ctx, { text: 'Terjadi kesalahan saat memproses foto.' });
    }
  });

  // Admin bisa mengirim gambar sebagai dokumen (mis. "Send as file") untuk foto menu/logo struk.
  bot.on('document', async (ctx) => {
    try {
      const session = ctx.session;
      if (!isAdmin(ctx.from?.id) || !session.admin?.action) return undefined;
      if (!/^image\//i.test(String(ctx.message?.document?.mime_type || ''))) return undefined;
      const handled = await handleAdminPhoto(ctx, session, session.admin);
      if (!handled) return undefined;
      return undefined;
    } catch (err) {
      console.error('[bot] document error:', err);
      return respondText(ctx, { text: 'Terjadi kesalahan saat memproses gambar.' });
    }
  });

  bot.catch((err, ctx) => {
    if (isAmbiguousNetError(err)) {
      console.warn('[bot] koneksi ke Telegram terputus:', err?.message || err);
      return;
    }
    console.error('[bot] fatal:', err);
    notifyAdmin(`⚠️ <b>Bot error</b>\n${escapeHtml(err?.message || String(err))}`).catch(() => {});
    ctx?.reply?.('Terjadi kesalahan. Coba lagi sebentar lagi.').catch?.(() => {});
  });

  return bot;
}

function startSweeps(bot) {
  const timers = [];
  // Job pembayaran (25 dtk): cek mutasi kredit topup/channel untuk tagihan yang belum lunas.
  timers.push(
    setInterval(() => {
      Promise.resolve()
        .then(() => pollQrisTopups())
        .then(() => pollQrisOrders())
        .then(() => pollSmmAutoPayments())
        .catch((err) => console.error('[topup] gagal:', err.message));
    }, 25_000),
  );
  // Job sweep (60 dtk): kedaluwarsa, kirim ulang order submit_failed, broadcast terjadwal.
  timers.push(
    setInterval(() => {
      Promise.resolve()
        .then(() => expireStaleOrders())
        .then(() => expireTopups())
        .then(() => processWaitingBalanceOrders())
        .then(() => runDueBroadcasts())
        .catch((err) => console.error('[sweep] gagal:', err.message));
    }, 60_000),
  );
  // Job rekonsiliasi (60 dtk): status hasil dari GET /v1/trx/{ref_id} bila webhook tidak masuk.
  timers.push(
    setInterval(() => {
      pollProcessingOrders(5)
        .then(() => finalizeRustJobs())
        .catch((err) => console.error('[poll] gagal:', err.message));
    }, 60_000),
  );
  // Refresh snapshot deposit + alert ambang.
  timers.push(
    setInterval(() => {
      refreshDeposit().catch(() => {});
    }, 300_000),
  );
  for (const timer of timers) timer.unref?.();
  return timers;
}

async function main() {
  loadEnvValues();
  const problems = validateConfig();
  if (problems.length) {
    console.error('[config] Konfigurasi belum lengkap. Isi .env lalu jalankan ulang:');
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }

  const bot = createBot();
  const app = createExpressApp(bot);
  const server = app.listen(config.port, '0.0.0.0', () => {
    console.log(`[server] ${config.storeName} listening on :${config.port} (${config.webhookUrl ? 'webhook' : 'polling'})`);
  });

  startCatalogSync(() => {
    const status = catalogStatus();
    console.log(`[catalog] siap: ${status.count} layanan aktif`);
  });
  startBackupSchedule();
  startDailyReport();
  const timers = startSweeps(bot);
  refreshDeposit().catch(() => {});

  try {
    const me = await bot.telegram.getMe();
    if (me?.username) {
      setSetting('bot_username', me.username);
      config.botUsername = config.botUsername || me.username;
    }
  } catch (err) {
    console.warn('[bot] getMe gagal:', err.message);
  }

  const publicCommands =
    config.smmPanelEnabled && !config.smmPanelAdminOnly ? [...COMMANDS, ...SMM_COMMANDS] : COMMANDS;
  bot.telegram.setMyCommands(publicCommands).catch(() => {});

  if (config.webhookUrl) {
    const url = `${config.webhookUrl}${app.locals.telegramWebhookPath}`;
    try {
      await bot.telegram.setWebhook(url, config.webhookSecret ? { secret_token: config.webhookSecret } : undefined);
      console.log('[bot] webhook Telegram aktif (long polling dimatikan)');
    } catch (err) {
      console.error('[bot] gagal setWebhook:', err.message);
    }
  } else {
    bot
      .launch({ dropPendingUpdates: true })
      .then(() => console.log('[bot] polling berhenti'))
      .catch((err) => console.error('[bot] gagal start polling:', err.message));
    console.log('[bot] long polling aktif');
  }

  syncCatalog({ delta: false })
    .then((res) => console.log(`[catalog] sync awal: ${res.inserted} baru, ${res.updated} update`))
    .catch((err) => console.error('[catalog] sync awal gagal:', err?.code || err?.message));

  let closing = false;
  async function shutdown(signal) {
    if (closing) return;
    closing = true;
    console.log(`[server] ${signal} diterima, menutup dengan rapi...`);
    for (const timer of timers) clearInterval(timer);
    try {
      if (config.webhookUrl) await bot.telegram.deleteWebhook().catch(() => {});
      else bot.stop(signal);
    } catch {
      /* bot belum berjalan */
    }
    server.close(() => {
      closeDb();
      process.exit(0);
    });
    setTimeout(() => {
      closeDb();
      process.exit(0);
    }, 5000).unref();
  }
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  main().catch((err) => {
    console.error('[bot] fatal saat start:', err);
    process.exit(1);
  });
}

export { COMMANDS, truncate, resetSession, getUserById };
