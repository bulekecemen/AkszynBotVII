import { creditBalance, debitBalance, getBalance } from '../db/balance.js';
import { findUser } from '../db/users.js';
import { logAdmin } from '../db/adminLog.js';
import { notifyUser } from '../services/notify.js';
import { queueSmmPendingResume } from '../services/smmPendingDeposit.js';
import { escapeHtml, rupiah } from '../ui/format.js';
import { answerCb, respondText } from '../ui/respond.js';
import { button, keyboard } from '../keyboards/mainMenu.js';

/**
 * Ubah saldo user (owner/operator): tambah atau kurangi.
 * nominal positif = admin_add, negatif = admin_reduce.
 */
export async function applyAdminBalance(adminId, targetText, nominal, note = '') {
  const user = findUser(targetText);
  if (!user) return { ok: false, reason: 'User tidak ditemukan.' };
  const amount = Math.trunc(Number(nominal) || 0);
  if (!amount) return { ok: false, reason: 'Nominal tidak valid.' };
  try {
    const result = amount > 0
      ? creditBalance(user.id, amount, 'admin_add', { note: note || 'Tambah saldo admin' })
      : debitBalance(user.id, Math.abs(amount), 'admin_reduce', { note: note || 'Kurangi saldo admin' });
    logAdmin(adminId, amount > 0 ? 'balance_add' : 'balance_reduce', 'user', user.telegram_id, `${amount > 0 ? '+' : '-'}${rupiah(Math.abs(amount))} ${note || ''}`.trim());
    const label = [user.first_name, user.username ? `@${user.username}` : `ID ${user.telegram_id}`].filter(Boolean).join(' · ');
    notifyUser(
      user.telegram_id,
      `💼 <b>Saldo Anda ${amount > 0 ? 'bertambah' : 'berkurang'}</b>\n<blockquote>Nominal: ${amount > 0 ? '+' : '-'}${rupiah(Math.abs(amount))}\nSaldo sekarang: ${rupiah(result.balance)}${note ? `\nCatatan: ${escapeHtml(note)}` : ''}</blockquote>`,
    ).catch(() => {});
    if (amount > 0) queueSmmPendingResume(user.id);
    return { ok: true, user, balance: result.balance, label };
  } catch (err) {
    if (err.message === 'SALDO_TIDAK_CUKUP') return { ok: false, reason: 'Saldo user tidak cukup untuk dikurangi.' };
    return { ok: false, reason: err.message };
  }
}

export async function promptAdminBalance(ctx, session) {
  session.admin = { action: 'balance' };
  return respondText(ctx, {
    text: '💼 <b>Tambah / Kurangi Saldo</b>\nKirim: <code>userId|username nominal [catatan]</code>\nContoh: <code>123456789 50000 bonus</code> (tambah)\nContoh: <code>@budi -10000 koreksi</code> (kurangi)',
    keyboard: keyboard([[button('❌ Batal', 'adm:usr')]]),
  });
}

export async function handleAdminBalanceText(ctx, session, text) {
  const parts = String(text).trim().split(/\s+/);
  const [target, nominal, ...rest] = parts;
  session.admin = null;
  const result = await applyAdminBalance(ctx.from.id, target, nominal, rest.join(' '));
  if (!result.ok) return respondText(ctx, { text: `❌ ${escapeHtml(result.reason)}`, keyboard: keyboard([[button('◀️ Pengguna & Saldo', 'adm:usr'), button('🏠 Menu Utama', 'm:main')]]) });
  return respondText(ctx, {
    text: `✅ Saldo <b>${escapeHtml(result.label)}</b> diubah.\nSaldo sekarang: <b>${rupiah(result.balance)}</b>`,
    keyboard: keyboard([[button('◀️ Pengguna & Saldo', 'adm:usr'), button('🏠 Menu Utama', 'm:main')]]),
  });
}

/** Command manual /addsaldo <userId|username> <nominal> [catatan] — tidak muncul di menu. */
export async function handleAddSaldoCommand(ctx) {
  const args = String(ctx.message?.text || '').trim().split(/\s+/).slice(1);
  if (args.length < 2) {
    await answerCb(ctx);
    return ctx.reply('Format: /addsaldo &lt;userId|username&gt; &lt;nominal&gt; [catatan]\nContoh: /addsaldo 123456789 50000 bonus', { parse_mode: 'HTML' });
  }
  const [target, nominal, ...rest] = args;
  const result = await applyAdminBalance(ctx.from.id, target, nominal, rest.join(' '));
  if (!result.ok) return ctx.reply(`❌ ${escapeHtml(result.reason)}`, { parse_mode: 'HTML' });
  return ctx.reply(`✅ Saldo <b>${escapeHtml(result.label)}</b> diperbarui. Saldo sekarang: <b>${rupiah(result.balance)}</b>`, { parse_mode: 'HTML' });
}

export { getBalance };
