import { config } from '../../config.js';
import { createVoucher, deleteVoucher, listVouchers, toggleVoucher } from '../../services/voucher.js';
import { answerCb, respondText } from '../../ui/respond.js';
import { button, keyboard } from '../../keyboards/mainMenu.js';
import { escapeHtml, formatDate, rupiah } from '../../ui/format.js';
import { logAdmin } from '../../db/adminLog.js';

function voucherListText() {
  const rows = listVouchers();
  const lines = [
    '🎟️ <b>Voucher / Kupon</b>',
    `<blockquote>Status fitur: ${config.voucherEnabled ? 'AKTIF' : 'NONAKTIF (aktifkan VOUCHER_ENABLED di ⚙️ Pengaturan .env)'}\nTotal voucher: ${rows.length}</blockquote>`,
  ];
  if (!rows.length) {
    lines.push('Belum ada voucher. Tekan ➕ Tambah Voucher.\nContoh: <code>DISKON10 percent 10 100 7</code>');
  } else {
    const list = rows.map((v) => {
      const value = v.discount_mode === 'percent' ? `${v.discount_value}%` : rupiah(v.discount_value);
      const quota = v.max_uses > 0 ? `${v.used_count}/${v.max_uses}` : `${v.used_count}/∞`;
      const exp = v.expires_at ? formatDate(v.expires_at) : 'tanpa batas';
      return `${v.active === 1 ? '🟢' : '🔴'} <b>${escapeHtml(v.code)}</b> · ${value} · kuota ${quota} · s/d ${exp}`;
    });
    lines.push(`<blockquote>${list.join('\n')}</blockquote>`);
  }
  return lines.join('\n');
}

function voucherKeyboard() {
  const rows = [[button('➕ Tambah Voucher', 'adm:vcr:add')]];
  const active = listVouchers().slice(0, 6);
  for (const v of active) {
    rows.push([button(`${v.active === 1 ? '🔴 Nonaktifkan' : '🟢 Aktifkan'} ${v.code}`, `adm:vcr:tog:${v.id}`), button(`🗑 Hapus ${v.code}`, `adm:vcr:del:${v.id}`)]);
  }
  rows.push([button('◀️ Panel Admin', 'adm:home'), button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

export async function handleVoucherAdmin(ctx, session, args) {
  const action = args[0] || 'list';
  if (action === 'list' || !action) {
    await answerCb(ctx);
    return respondText(ctx, { text: voucherListText(), keyboard: voucherKeyboard() });
  }
  if (action === 'add') {
    await answerCb(ctx);
    session.admin = { action: 'vcr:add' };
    return respondText(ctx, {
      text: [
        '➕ <b>Tambah Voucher</b>',
        'Kirim format: <code>KODE MODE NILAI KUOTA HARI</code>',
        '<blockquote>KODE: huruf/angka, contoh DISKON10\nMODE: flat (potongan Rp) atau percent (%)\nNILAI: angka, contoh 10 atau 5000\nKUOTA: maksimal pemakaian, 0 = tanpa batas\nHARI: masa berlaku dalam hari, 0 = tanpa kedaluwarsa</blockquote>',
        'Contoh: <code>DISKON10 percent 10 100 7</code>',
      ].join('\n'),
      keyboard: keyboard([[button('❌ Batal', 'adm:vcr:list')]]),
    });
  }
  if (action === 'tog' || action === 'del') {
    const id = Number(args[1]);
    const voucher = listVouchers().find((v) => Number(v.id) === id);
    if (!voucher) {
      await answerCb(ctx, 'Voucher tidak ditemukan.', true);
      return respondText(ctx, { text: voucherListText(), keyboard: voucherKeyboard() });
    }
    if (action === 'tog') {
      toggleVoucher(id, voucher.active !== 1);
      logAdmin(ctx.from.id, 'voucher_toggle', 'voucher', voucher.code, voucher.active === 1 ? 'off' : 'on');
      await answerCb(ctx, voucher.active === 1 ? 'Voucher dinonaktifkan.' : 'Voucher diaktifkan.');
    } else {
      deleteVoucher(id);
      logAdmin(ctx.from.id, 'voucher_delete', 'voucher', voucher.code, '');
      await answerCb(ctx, 'Voucher dihapus.');
    }
    return respondText(ctx, { text: voucherListText(), keyboard: voucherKeyboard() });
  }
  await answerCb(ctx);
  return respondText(ctx, { text: voucherListText(), keyboard: voucherKeyboard() });
}

export async function handleVoucherAdminText(ctx, session, admin, text) {
  const parts = String(text || '').trim().split(/\s+/);
  if (parts.length < 5) {
    return respondText(ctx, {
      text: '❌ Format salah. Contoh: <code>DISKON10 percent 10 100 7</code>',
      keyboard: keyboard([[button('❌ Batal', 'adm:vcr:list')]]),
    });
  }
  const [rawCode, rawMode, rawValue, rawQuota, rawDays] = parts;
  const code = rawCode.toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const mode = rawMode.toLowerCase();
  const value = Number(String(rawValue).replace(/[^\d]/g, ''));
  const maxUses = Number(String(rawQuota).replace(/[^\d]/g, '')) || 0;
  const days = Number(String(rawDays).replace(/[^\d]/g, '')) || 0;
  if (!code || code.length > 24) return respondText(ctx, { text: '❌ Kode voucher tidak valid.', keyboard: keyboard([[button('❌ Batal', 'adm:vcr:list')]]) });
  if (!['flat', 'percent'].includes(mode)) return respondText(ctx, { text: '❌ Mode harus flat atau percent.', keyboard: keyboard([[button('❌ Batal', 'adm:vcr:list')]]) });
  if (!value || value <= 0 || (mode === 'percent' && value > 100)) return respondText(ctx, { text: '❌ Nilai diskon tidak valid.', keyboard: keyboard([[button('❌ Batal', 'adm:vcr:list')]]) });
  try {
    const expiresAt = days > 0 ? new Date(Date.now() + days * 86400_000).toISOString() : null;
    const voucher = createVoucher({ code, discountMode: mode, discountValue: value, maxUses, expiresAt });
    logAdmin(ctx.from.id, 'voucher_create', 'voucher', voucher.code, `${mode} ${value} kuota ${maxUses} hari ${days}`);
    session.admin = null;
    return respondText(ctx, {
      text: `✅ Voucher <b>${escapeHtml(voucher.code)}</b> dibuat.${config.voucherEnabled ? '' : '\n⚠️ Fitur voucher masih NONAKTIF; aktifkan VOUCHER_ENABLED di ⚙️ Pengaturan .env.'}`,
      keyboard: keyboard([[button('🎟️ Daftar Voucher', 'adm:vcr:list')], [button('◀️ Panel Admin', 'adm:home')]]),
    });
  } catch (err) {
    const dup = /unique/i.test(String(err.message || ''));
    return respondText(ctx, {
      text: dup ? `❌ Kode <b>${escapeHtml(code)}</b> sudah ada.` : `❌ Gagal membuat voucher: ${escapeHtml(err.message || '')}`,
      keyboard: keyboard([[button('❌ Batal', 'adm:vcr:list')]]),
    });
  }
}
