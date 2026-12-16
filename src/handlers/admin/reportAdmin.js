import cron from 'node-cron';
import { config } from '../../config.js';
import { getDb } from '../../db/index.js';
import { countUsers } from '../../db/users.js';
import { orderStats, recentOrders, topProducts } from '../../db/orders.js';
import { listAdminLogs } from '../../db/adminLog.js';
import { depositSummary } from '../../services/deposit.js';
import { notifyAdmin } from '../../services/notify.js';
import { storeName } from '../../services/settings.js';
import { reportAdminKeyboard } from '../../keyboards/admin.js';
import { isOwnerCtx } from '../../middlewares/adminGuard.js';
import { answerCb, respondText } from '../../ui/respond.js';
import { escapeHtml, formatDate, rupiah, truncate } from '../../ui/format.js';

function rangeFor(period) {
  const now = new Date();
  const to = now.toISOString();
  let from = new Date(now);
  if (period === 'day') from.setHours(0, 0, 0, 0);
  else if (period === 'week') from = new Date(now.getTime() - 7 * 24 * 3600_000);
  else from = new Date(now.getTime() - 30 * 24 * 3600_000);
  return { from: from.toISOString(), to };
}

export function reportText(period = 'day', { showProfit = true } = {}) {
  const { from, to } = rangeFor(period);
  const stats = orderStats(from, to);
  const deposit = depositSummary();
  const label = { day: 'Hari Ini', week: '7 Hari', month: '30 Hari' }[period] || period;
  const lines = [
    `📊 <b>Laporan — ${label}</b>`,
    `<blockquote>Total order: ${stats.total}\nOmzet: <b>${rupiah(stats.omzet)}</b>${showProfit ? `\nModal: ${rupiah(stats.modal)}\nLaba: <b>${rupiah(stats.laba)}</b>` : ''}\nOrder gagal: ${stats.failed}\nTotal user: ${countUsers()}\nSisa deposit provider: ${deposit.available === null ? 'belum ada snapshot' : rupiah(deposit.available)}</blockquote>`,
  ];
  const recent = recentOrders(5, from, to);
  lines.push('🧾 <b>Order Terbaru</b>');
  lines.push(`<blockquote>${recent.map((o) => `#${o.id} ${escapeHtml(String(o.service_name || '').slice(0, 24))} · ${rupiah(o.sell_amount)} · ${escapeHtml(o.status)}`).join('\n') || 'Belum ada order.'}</blockquote>`);
  return lines.join('\n');
}

function csvForOrders(period = 'month') {
  const { from, to } = rangeFor(period);
  const orders = recentOrders(2000, from, to);
  const header = 'id,kode,user_id,layanan,tujuan,qty,harga_jual,modal,laba,metode,status,created_at,completed_at';
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = orders.map((o) =>
    [o.id, o.code, o.user_id, o.service_name, o.destination, o.qty, o.sell_amount, o.cost_amount, o.profit, o.payment_method, o.status, o.created_at, o.completed_at].map(esc).join(','),
  );
  return [header, ...rows].join('\n');
}

export function startDailyReport() {
  const [hh, mm] = String(config.jamLaporan || '08:00').split(':').map((n) => parseInt(n, 10));
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  const expr = `${Math.min(59, Math.max(0, mm))} ${Math.min(23, Math.max(0, hh))} * * *`;
  return cron.schedule(
    expr,
    async () => {
      try {
        await notifyAdmin(`📈 <b>Laporan Harian — ${escapeHtml(storeName())}</b>\n${reportText('day', { showProfit: false })}`);
      } catch (err) {
        console.error('[laporan] gagal kirim laporan harian:', err.message);
      }
    },
    { timezone: config.timezone },
  );
}

export async function handleReportAdmin(ctx, session, rest) {
  const action = rest[0];
  const owner = isOwnerCtx(ctx);
  if (!action) {
    await answerCb(ctx);
    return respondText(ctx, { text: reportText('day', { showProfit: owner }), keyboard: reportAdminKeyboard({ owner }) });
  }
  if (['day', 'week', 'month'].includes(action)) {
    await answerCb(ctx);
    return respondText(ctx, { text: reportText(action, { showProfit: owner }), keyboard: reportAdminKeyboard({ owner }) });
  }
  if (action === 'top') {
    await answerCb(ctx);
    const { from, to } = rangeFor('month');
    const rows = topProducts(10, from, to);
    return respondText(ctx, {
      text: `🏆 <b>Produk Terlaris (30 hari)</b>\n<blockquote>${rows.map((r, i) => `${i + 1}. ${escapeHtml(r.service_name || '-')} — ${r.qty} qty, ${r.orders} order, ${rupiah(r.omzet)}`).join('\n') || 'Belum ada data.'}</blockquote>`,
      keyboard: reportAdminKeyboard({ owner }),
    });
  }
  if (action === 'log') {
    await answerCb(ctx);
    const logs = listAdminLogs(15);
    const lines = ['📋 <b>Audit Log Admin</b>', `<blockquote>${logs.map((l) => `${formatDate(l.created_at)} · ${escapeHtml(String(l.action))}${l.target_type ? ` · ${escapeHtml(l.target_type)}:${escapeHtml(String(l.target_id || ''))}` : ''}${l.note ? ` · ${escapeHtml(String(l.note).slice(0, 40))}` : ''}\n   admin <code>${l.admin_id}</code>`).join('\n') || 'Belum ada log.'}</blockquote>`];
    return respondText(ctx, { text: truncate(lines.join('\n'), 3900), keyboard: reportAdminKeyboard({ owner }) });
  }
  if (action === 'csv') {
    if (!owner) return answerCb(ctx, 'Ekspor CSV khusus OWNER.', true);
    await answerCb(ctx, 'Menyiapkan CSV...');
    const csv = csvForOrders('month');
    try {
      await ctx.telegram.sendDocument(
        ctx.chat.id,
        { source: Buffer.from(csv, 'utf8'), filename: `laporan-order-${new Date().toISOString().slice(0, 10)}.csv` },
        { caption: '📤 Ekspor order 30 hari terakhir (CSV).' },
      );
    } catch (err) {
      return respondText(ctx, { text: `❌ Gagal mengirim CSV: ${escapeHtml(err.message)}`, keyboard: reportAdminKeyboard({ owner }) });
    }
    return answerCb(ctx);
  }
  return answerCb(ctx);
}

export { getDb };
