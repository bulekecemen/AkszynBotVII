import { isAdmin, isOwner, isOperator } from '../config.js';

export function actorId(ctx) {
  return ctx.from?.id ?? ctx.chat?.id;
}

export function isAdminCtx(ctx) {
  return isAdmin(actorId(ctx));
}

export function isOwnerCtx(ctx) {
  return isOwner(actorId(ctx));
}

export function isOperatorCtx(ctx) {
  return isOperator(actorId(ctx));
}

export function denyMessage(ctx) {
  return ctx.reply('⛔ Perintah ini khusus admin toko.').catch(() => {});
}

/** Middleware/guard: tolak user yang bukan admin (OWNER/OPERATOR/ADMIN). */
export function requireAdmin(ctx) {
  if (isAdminCtx(ctx)) return true;
  denyMessage(ctx);
  return false;
}

/** Guard khusus owner: markup, API, hapus data, lihat modal, ekspor. */
export function requireOwner(ctx) {
  if (isOwnerCtx(ctx)) return true;
  ctx.reply('⛔ Fitur ini khusus OWNER toko.').catch(() => {});
  return false;
}

export function roleLabel(ctx) {
  if (isOwnerCtx(ctx)) return 'OWNER';
  if (isOperatorCtx(ctx)) return 'OPERATOR';
  return 'ADMIN';
}
