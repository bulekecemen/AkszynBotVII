import { config } from '../../config.js';
import { logAdmin } from '../../db/adminLog.js';
import { broadcastHistory, broadcastTargets, createBroadcast, runBroadcast } from '../../services/broadcast.js';
import { notifyUser } from '../../services/notify.js';
import { button, keyboard } from '../../keyboards/mainMenu.js';
import { answerCb, respondText } from '../../ui/respond.js';
import { escapeHtml, formatDate, truncate } from '../../ui/format.js';

const TARGET_LABEL = { all: 'Semua User', active: 'User Aktif 30 Hari', balance: 'Pemilik Saldo' };

export async function handleBroadcastAdmin(ctx, session, rest) {
  const action = rest[0];
  if (!action) {
    await answerCb(ctx);
    return respondText(ctx, {
      text: '📢 <b>Broadcast</b>\n<blockquote>Pilih target broadcast. Pesan dikirim dengan jeda anti-flood (±30 detik per 20 pesan). User yang memblokir bot dilewati otomatis.</blockquote>',
      keyboard: keyboard([
        [button(`📣 ${TARGET_LABEL.all}`, 'adm:bcast:all'), button(`🔥 ${TARGET_LABEL.active}`, 'adm:bcast:active')],
        [button(`💰 ${TARGET_LABEL.balance}`, 'adm:bcast:balance'), button('🗂️ Riwayat', 'adm:bcast:hist')],
        [button('◀️ Kembali', 'adm:usr'), button('🏠 Menu Utama', 'm:main')],
      ]),
    });
  }
  if (['all', 'active', 'balance'].includes(action)) {
    await answerCb(ctx);
    session.admin = { action: 'bcast', target: action };
    const count = broadcastTargets(action).length;
    return respondText(ctx, {
      text: `📢 <b>Broadcast ke: ${TARGET_LABEL[action]}</b>\nTarget: ${count} user\n\nKirim teks pesan broadcast (HTML didukung).`,
      keyboard: keyboard([[button('❌ Batal', 'adm:bcast')]]),
    });
  }
  if (action === 'hist') {
    await answerCb(ctx);
    const rows = broadcastHistory(10);
    return respondText(ctx, {
      text: `🗂️ <b>Riwayat Broadcast</b>\n<blockquote>${rows.map((r) => `#${r.id} ${TARGET_LABEL[r.target_type] || r.target_type} · ${r.status} · terkirim ${r.sent_count} · gagal ${r.failed_count}\n   ${formatDate(r.created_at)} · ${escapeHtml(String(r.message || '').slice(0, 40))}`).join('\n') || 'Belum ada broadcast.'}</blockquote>`,
      keyboard: keyboard([[button('◀️ Kembali', 'adm:bcast')], [button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  if (action === 'send') {
    const admin = session.admin;
    if (!admin?.message || !admin?.target) return answerCb(ctx, 'Tidak ada pesan broadcast.', true);
    await answerCb(ctx, 'Broadcast dimulai...');
    session.admin = null;
    const row = createBroadcast({ targetType: admin.target, message: admin.message, createdBy: ctx.from.id });
    const creatorId = ctx.from.id;
    runBroadcast(row.id)
      .then((summary) => {
        logAdmin(creatorId, 'broadcast', 'broadcast', row.id, `${TARGET_LABEL[admin.target]} · terkirim ${summary.sent} · gagal ${summary.failed}`);
        notifyUser(creatorId, `✅ <b>Broadcast #${row.id} selesai</b>\n<blockquote>Target: ${TARGET_LABEL[admin.target]}\nTerkirim: ${summary.sent}\nGagal/diblokir: ${summary.failed}</blockquote>`).catch(() => {});
      })
      .catch((err) => notifyUser(creatorId, `❌ Broadcast gagal: ${escapeHtml(err.message)}`).catch(() => {}));
    return respondText(ctx, { text: `🚀 <b>Broadcast #${row.id} dimulai</b>\nTarget: ${TARGET_LABEL[admin.target]}\nBot akan mengirim pesan dengan jeda anti-flood dan memberi tahu hasilnya.`, keyboard: keyboard([[button('◀️ Pengguna & Saldo', 'adm:usr')], [button('🏠 Menu Utama', 'm:main')]]) });
  }
  if (action === 'sched') {
    const admin = session.admin;
    if (!admin?.message) return answerCb(ctx, 'Tidak ada pesan.', true);
    await answerCb(ctx);
    admin.action = 'bcast_sched';
    return respondText(ctx, {
      text: '🗓️ Kirim waktu kirim dengan format <code>YYYY-MM-DD HH:MM</code> (WIB / Asia/Jakarta).',
      keyboard: keyboard([[button('❌ Batal', 'adm:bcast')]]),
    });
  }
  if (action === 'cancel') {
    session.admin = null;
    await answerCb(ctx, 'Broadcast dibatalkan.');
    return handleBroadcastAdmin(ctx, session, []);
  }
  return answerCb(ctx);
}

export async function handleBroadcastAdminText(ctx, session, admin, text) {
  if (admin.action === 'bcast') {
    const message = String(text).trim();
    if (message.length < 2) return ctx.reply('Pesan terlalu pendek.');
    const next = { ...admin, action: 'bcast_confirm', message: message.slice(0, 3800) };
    session.admin = next;
    const count = broadcastTargets(next.target).length;
    return respondText(ctx, {
      text: `👀 <b>Pratinjau Broadcast</b>\nTarget: ${TARGET_LABEL[next.target]} (${count} user)\n\n<blockquote>${escapeHtml(next.message.slice(0, 500))}</blockquote>\nKirim sekarang atau jadwalkan?`,
      keyboard: keyboard([
        [button('✅ Kirim Sekarang', 'adm:bcast:send'), button('🗓️ Jadwalkan', 'adm:bcast:sched')],
        [button('❌ Batal', 'adm:bcast:cancel')],
      ]),
    });
  }
  if (admin.action === 'bcast_sched') {
    const match = String(text).trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})$/);
    if (!match) return ctx.reply('Format salah. Contoh: 2026-12-20 09:00');
    const iso = new Date(`${match[1]}T${match[2]}:${match[3]}:00+07:00`).toISOString();
    const row = createBroadcast({ targetType: admin.target, message: admin.message, createdBy: ctx.from.id, scheduledAt: iso });
    logAdmin(ctx.from.id, 'broadcast_schedule', 'broadcast', row.id, iso);
    session.admin = null;
    return respondText(ctx, {
      text: `🗓️ <b>Broadcast #${row.id} dijadwalkan</b>\nWaktu: ${formatDate(iso, { withZone: true })}`,
      keyboard: keyboard([[button('◀️ Broadcast', 'adm:bcast')], [button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  return false;
}

export { config, truncate };
