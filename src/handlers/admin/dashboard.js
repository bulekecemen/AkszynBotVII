import { getDb } from '../../db/index.js';
import { countUsers } from '../../db/users.js';
import { depositSummary } from '../../services/deposit.js';
import { storeName, isMaintenance } from '../../services/settings.js';
import { adminHomeKeyboard } from '../../keyboards/admin.js';
import { answerCb, respondText } from '../../ui/respond.js';
import { escapeHtml, rupiah, formatDate } from '../../ui/format.js';
import { roleLabel } from '../../middlewares/adminGuard.js';
import { handleCatalogAdmin, handleCatalogAdminText } from './catalogAdmin.js';
import { handleLookAdmin, handleLookAdminText, handleLookPhoto } from './lookAdmin.js';
import { handleConnectionAdmin, handleConnectionAdminText } from './connectionAdmin.js';
import { handleUsersAdmin, handleUsersAdminText } from './usersAdmin.js';
import { handleReportAdmin } from './reportAdmin.js';
import { handleBroadcastAdmin, handleBroadcastAdminText } from './broadcastAdmin.js';
import { handleAssistantAdmin, handleAssistantAdminText } from './assistantAdmin.js';
import { handleReceiptAdmin, handleReceiptAdminText, handleReceiptAdminPhoto } from './receiptAdmin.js';
import { handleVerifyAdmin, handleVerifyAdminText } from './verifyAdmin.js';
import { handleTopupAdminCallback, handleOrderAdminCallback } from '../../scenes/adminConfirmTopup.js';
import { handleAdminBalanceText } from '../../scenes/adminBalance.js';
import { handleEnvAdmin, handleEnvAdminText } from './envAdmin.js';
import { handleVoucherAdmin, handleVoucherAdminText } from './voucherAdmin.js';
import { handleFeatureAdmin, handleFeatureAdminText } from './featureAdmin.js';
import { handleReviewAdminCallback } from '../review.js';

export async function showAdminPanel(ctx) {
  const db = getDb();
  const pendingOrder = db.prepare("SELECT COUNT(*) AS n FROM skp_orders WHERE status IN ('waiting_confirmation','awaiting_confirmation')").get().n;
  const failedOrder = db.prepare("SELECT COUNT(*) AS n FROM skp_orders WHERE status = 'failed'").get().n;
  const pendingTopup = db.prepare("SELECT COUNT(*) AS n FROM topups WHERE status = 'waiting_manual'").get().n;
  const completed = db.prepare("SELECT COUNT(*) AS n FROM skp_orders WHERE status = 'completed'").get().n;
  const deposit = depositSummary();
  const text = [
    `⚙️ <b>Panel Admin — ${escapeHtml(storeName())}</b>`,
    `<blockquote>Peran: ${roleLabel(ctx)}\nUser: ${countUsers()} · Order selesai: ${completed}\nMenunggu konfirmasi bayar: ${pendingOrder} · Topup manual: ${pendingTopup}\nOrder gagal: ${failedOrder}\nDeposit tersedia: ${deposit.available === null ? 'belum ada snapshot' : rupiah(deposit.available)}${deposit.stale ? ' (stale)' : ''}\nMaintenance: ${isMaintenance() ? 'AKTIF' : 'nonaktif'}\nWaktu: ${formatDate(new Date().toISOString(), { withZone: true })}</blockquote>`,
  ].join('\n');
  return respondText(ctx, { text, keyboard: adminHomeKeyboard() });
}

/** Router callback adm:<section>:<...>. */
export async function handleAdminCallback(ctx, session, rest) {
  const [section, ...args] = rest;
  // Setiap tombol panel memulai aksi baru; prompt teks lama dibuang.
  // Kirim/jadwalkan broadcast masih membutuhkan isi prompt (pesan & target) dari session.admin.
  const keepBroadcastDraft = section === 'bcast' && ['send', 'sched', 'addch'].includes(args[0]);
  if (!keepBroadcastDraft) session.admin = null;
  if (!section || section === 'home' || section === 'menu') {
    await answerCb(ctx);
    return showAdminPanel(ctx);
  }
  if (section === 'tp') return handleTopupAdminCallback(ctx, args);
  if (section === 'ord') return handleOrderAdminCallback(ctx, args);
  if (section === 'cat') return handleCatalogAdmin(ctx, session, args);
  if (section === 'look') return handleLookAdmin(ctx, session, args);
  if (section === 'rcpt') return handleReceiptAdmin(ctx, session, args);
  if (section === 'conn') return handleConnectionAdmin(ctx, session, args);
  if (section === 'env') return handleEnvAdmin(ctx, session, args);
  if (section === 'vcr') return handleVoucherAdmin(ctx, session, args);
  if (section === 'feat') return handleFeatureAdmin(ctx, session, args);
  if (section === 'rev') return handleReviewAdminCallback(ctx, args);
  if (section === 'v') return handleVerifyAdmin(ctx, session, args);
  if (section === 'usr') return handleUsersAdmin(ctx, session, args);
  if (section === 'rep') return handleReportAdmin(ctx, session, args);
  if (section === 'bcast') return handleBroadcastAdmin(ctx, session, args);
  if (section === 'ai') return handleAssistantAdmin(ctx, session, args);
  if (section === 'faq') return handleAssistantAdmin(ctx, session, ['list']);
  return answerCb(ctx);
}

/** Router input teks admin sesuai session.admin.action. */
export async function handleAdminText(ctx, session, admin, text) {
  if (!admin?.action) return false;
  if (admin.action === 'balance') return handleAdminBalanceText(ctx, session, text);
  if (admin.action.startsWith('cat:')) return handleCatalogAdminText(ctx, session, admin, text);
  if (admin.action.startsWith('look:')) return handleLookAdminText(ctx, session, admin, text);
  if (admin.action.startsWith('rcpt:')) return handleReceiptAdminText(ctx, session, admin, text);
  if (admin.action.startsWith('conn:')) return handleConnectionAdminText(ctx, session, admin, text);
  if (admin.action.startsWith('env:')) return handleEnvAdminText(ctx, session, admin, text);
  if (admin.action.startsWith('vcr:')) return handleVoucherAdminText(ctx, session, admin, text);
  if (admin.action.startsWith('feat:')) return handleFeatureAdminText(ctx, session, admin, text);
  if (admin.action.startsWith('v:')) return handleVerifyAdminText(ctx, session, admin, text);
  if (admin.action.startsWith('usr:')) return handleUsersAdminText(ctx, session, admin, text);
  if (admin.action.startsWith('bcast')) return handleBroadcastAdminText(ctx, session, admin, text);
  if (admin.action.startsWith('ai')) return handleAssistantAdminText(ctx, session, admin, text);
  return false;
}

/** Router foto admin (foto menu, logo struk). */
export async function handleAdminPhoto(ctx, session, admin) {
  if (!admin?.action) return false;
  if (await handleLookPhoto(ctx, session, admin)) return true;
  if (await handleReceiptAdminPhoto(ctx, session, admin)) return true;
  return false;
}
