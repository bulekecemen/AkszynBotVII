import { config } from '../../config.js';
import { logAdmin } from '../../db/adminLog.js';
import {
  broadcastHistory,
  broadcastTargets,
  createBroadcast,
  parseChannels,
  runBroadcast,
} from '../../services/broadcast.js';
import { notifyUser } from '../../services/notify.js';
import { button, keyboard } from '../../keyboards/mainMenu.js';
import { answerCb, respondText } from '../../ui/respond.js';
import { escapeHtml, formatDate, truncate } from '../../ui/format.js';

const TARGET_LABEL = { all: 'Semua User', active: 'User Aktif 30 Hari', balance: 'Pemilik Saldo', channel: 'Channel' };

function senderLabel(ctx) {
  const from = ctx.from || {};
  if (from.username) return `@${from.username}`;
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ').trim();
  return name || String(from.id || 'admin');
}

function previewText(admin) {
  const channels = parseChannels(admin.channel || '');
  const count = admin.target === 'channel' ? channels.length : broadcastTargets(admin.target).length;
  const targetLine =
    admin.target === 'channel'
      ? `Target: Channel (${channels.length} channel)`
      : `Target: ${TARGET_LABEL[admin.target]} (${count} user)`;
  const channelLine = channels.length ? `Channel: ${escapeHtml(channels.join(', '))}` : 'Channel: —';
  return `👀 <b>Pratinjau Broadcast</b>\n${targetLine}\n${channelLine}\nHeader: 📢 Broadcast dari ${escapeHtml(admin.sender || 'admin')}\n\n<blockquote>${escapeHtml(admin.message.slice(0, 500))}</blockquote>\nKirim sekarang atau jadwalkan?`;
}

function previewKeyboard(admin) {
  const rows = [
    [button('✅ Kirim Sekarang', 'adm:bcast:send'), button('🗓️ Jadwalkan', 'adm:bcast:sched')],
  ];
  if (admin.target !== 'channel') rows.push([button('📡 Tambah Channel', 'adm:bcast:addch')]);
  rows.push([button('❌ Batal', 'adm:bcast:cancel')]);
  return keyboard(rows);
}

function channelPrompt(next) {
  const text =
    next.target === 'channel'
      ? '📡 <b>Kirim ke Channel</b>\n<blockquote>Kirim username channel (contoh <code>@namachannel</code>) atau ID channel (<code>-100...</code>). Beberapa channel dipisah koma (maks 20). Bot harus sudah menjadi admin di channel.</blockquote>'
      : '📡 <b>Tambah Channel</b>\n<blockquote>Kirim username channel (contoh <code>@namachannel</code>) atau ID channel (<code>-100...</code>). Beberapa channel dipisah koma (maks 20). Bot harus sudah menjadi admin di channel.</blockquote>';
  return { text, keyboard: keyboard([[button('❌ Batal', 'adm:bcast')]]) };
}

export async function handleBroadcastAdmin(ctx, session, rest) {
  const action = rest[0];
  if (!action) {
    await answerCb(ctx);
    return respondText(ctx, {
      text: '📢 <b>Broadcast</b>\n<blockquote>Pesan dikirim dengan header <code>📢 Broadcast dari @username</code> dan jeda anti-flood (±30 detik per 20 pesan). Pilih target user; di pratinjau Anda bisa menambah channel. User yang memblokir bot atau channel yang gagal dilewati otomatis.</blockquote>',
      keyboard: keyboard([
        [button(`📣 ${TARGET_LABEL.all}`, 'adm:bcast:all'), button(`🔥 ${TARGET_LABEL.active}`, 'adm:bcast:active')],
        [button(`💰 ${TARGET_LABEL.balance}`, 'adm:bcast:balance'), button('📡 Kirim ke Channel', 'adm:bcast:channel')],
        [button('🗂️ Riwayat', 'adm:bcast:hist')],
        [button('◀️ Kembali', 'adm:usr'), button('🏠 Menu Utama', 'm:main')],
      ]),
    });
  }
  if (['all', 'active', 'balance'].includes(action)) {
    await answerCb(ctx);
    session.admin = { action: 'bcast', target: action, sender: senderLabel(ctx), channel: null };
    const count = broadcastTargets(action).length;
    return respondText(ctx, {
      text: `📢 <b>Broadcast ke: ${TARGET_LABEL[action]}</b>\nTarget: ${count} user\n\nKirim teks pesan broadcast (HTML didukung).`,
      keyboard: keyboard([[button('❌ Batal', 'adm:bcast')]]),
    });
  }
  if (action === 'channel') {
    await answerCb(ctx);
    session.admin = { action: 'bcast_channel', target: 'channel', sender: senderLabel(ctx), channel: null, message: null };
    return respondText(ctx, channelPrompt(session.admin));
  }
  if (action === 'addch') {
    const admin = session.admin;
    if (!admin?.message || !admin?.target) return answerCb(ctx, 'Tidak ada pesan broadcast.', true);
    await answerCb(ctx);
    admin.action = 'bcast_channel';
    return respondText(ctx, channelPrompt(admin));
  }
  if (action === 'hist') {
    await answerCb(ctx);
    const rows = broadcastHistory(10);
    return respondText(ctx, {
      text: `🗂️ <b>Riwayat Broadcast</b>\n<blockquote>${rows.map((r) => {
        const ch = r.channel_target ? ` · channel ${r.channel_sent || 0}/${r.channel_failed || 0} (${escapeHtml(r.channel_target)})` : '';
        return `#${r.id} ${TARGET_LABEL[r.target_type] || r.target_type} · ${r.status} · terkirim ${r.sent_count} · gagal ${r.failed_count}${ch}\n   ${formatDate(r.created_at)} · ${escapeHtml(String(r.message || '').slice(0, 40))}`;
      }).join('\n') || 'Belum ada broadcast.'}</blockquote>`,
      keyboard: keyboard([[button('◀️ Kembali', 'adm:bcast')], [button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  if (action === 'send') {
    const admin = session.admin;
    if (!admin?.message || !admin?.target) return answerCb(ctx, 'Tidak ada pesan broadcast.', true);
    const channels = parseChannels(admin.channel || '');
    if (admin.target === 'channel' && !channels.length) return answerCb(ctx, 'Channel belum diatur.', true);
    await answerCb(ctx, 'Broadcast dimulai...');
    session.admin = null;
    const row = createBroadcast({
      targetType: admin.target,
      message: admin.message,
      createdBy: ctx.from.id,
      channelTarget: channels.join(', ') || null,
      sender: admin.sender || senderLabel(ctx),
    });
    const creatorId = ctx.from.id;
    runBroadcast(row.id)
      .then((summary) => {
        const channelNote = channels.length
          ? `\nChannel terkirim: ${summary.channelSent} · gagal: ${summary.channelFailed}`
          : '';
        const errorNote = summary.channelErrors?.length
          ? `\n<blockquote>${escapeHtml(summary.channelErrors.slice(0, 5).join('\n'))}</blockquote>`
          : '';
        logAdmin(
          creatorId,
          'broadcast',
          'broadcast',
          row.id,
          `${TARGET_LABEL[admin.target]} · terkirim ${summary.sent} · gagal ${summary.failed}${channels.length ? ` · channel ${summary.channelSent}/${summary.channelFailed}` : ''}`,
        );
        notifyUser(
          creatorId,
          `✅ <b>Broadcast #${row.id} selesai</b>\n<blockquote>Target: ${TARGET_LABEL[admin.target]}\nTerkirim: ${summary.sent}\nGagal/diblokir: ${summary.failed}${channelNote}</blockquote>${errorNote}`,
        ).catch(() => {});
      })
      .catch((err) => notifyUser(creatorId, `❌ Broadcast gagal: ${escapeHtml(err.message)}`).catch(() => {}));
    return respondText(ctx, {
      text: `🚀 <b>Broadcast #${row.id} dimulai</b>\nTarget: ${TARGET_LABEL[admin.target]}${channels.length ? `\nChannel: ${escapeHtml(channels.join(', '))}` : ''}\nBot akan mengirim pesan dengan jeda anti-flood dan memberi tahu hasilnya.`,
      keyboard: keyboard([[button('◀️ Pengguna & Saldo', 'adm:usr')], [button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  if (action === 'sched') {
    const admin = session.admin;
    if (!admin?.message) return answerCb(ctx, 'Tidak ada pesan.', true);
    if (admin.target === 'channel' && !parseChannels(admin.channel || '').length) return answerCb(ctx, 'Channel belum diatur.', true);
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
  if (admin.action === 'bcast_channel') {
    const channels = parseChannels(text);
    if (!channels.length) {
      return ctx.reply('Channel tidak valid. Contoh: @namachannel atau -1001234567890. Pisahkan beberapa channel dengan koma.');
    }
    const next = { ...admin, channel: channels.join(', ') };
    if (next.target === 'channel') {
      next.action = 'bcast';
      session.admin = next;
      return respondText(ctx, {
        text: `📡 <b>Channel: ${escapeHtml(next.channel)}</b>\n\nSekarang kirim teks pesan broadcast (HTML didukung).`,
        keyboard: keyboard([[button('❌ Batal', 'adm:bcast')]]),
      });
    }
    next.action = 'bcast_confirm';
    session.admin = next;
    return respondText(ctx, { text: previewText(next), keyboard: previewKeyboard(next) });
  }
  if (admin.action === 'bcast') {
    const message = String(text).trim();
    if (message.length < 2) return ctx.reply('Pesan terlalu pendek.');
    const next = { ...admin, action: 'bcast_confirm', message: message.slice(0, 3800) };
    session.admin = next;
    return respondText(ctx, { text: previewText(next), keyboard: previewKeyboard(next) });
  }
  if (admin.action === 'bcast_sched') {
    const match = String(text).trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})$/);
    if (!match) return ctx.reply('Format salah. Contoh: 2026-12-20 09:00');
    const iso = new Date(`${match[1]}T${match[2]}:${match[3]}:00+07:00`).toISOString();
    const channels = parseChannels(admin.channel || '');
    const row = createBroadcast({
      targetType: admin.target,
      message: admin.message,
      createdBy: ctx.from.id,
      scheduledAt: iso,
      channelTarget: channels.join(', ') || null,
      sender: admin.sender || senderLabel(ctx),
    });
    logAdmin(ctx.from.id, 'broadcast_schedule', 'broadcast', row.id, `${iso}${channels.length ? ` · channel ${channels.join(', ')}` : ''}`);
    session.admin = null;
    return respondText(ctx, {
      text: `🗓️ <b>Broadcast #${row.id} dijadwalkan</b>\nWaktu: ${formatDate(iso, { withZone: true })}${channels.length ? `\nChannel: ${escapeHtml(channels.join(', '))}` : ''}`,
      keyboard: keyboard([[button('◀️ Broadcast', 'adm:bcast')], [button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  return false;
}

export { config, truncate };
