import { isAdmin } from '../config.js';
import { isMaintenance } from '../services/settings.js';
import { maintenanceBannerText } from '../services/theme.js';
import { resetSession } from '../middlewares/session.js';
import { registerReferral } from '../services/referral.js';
import { needsVerification } from '../services/verify.js';
import { startBuy } from '../scenes/buyWizard.js';
import { showVerification, requireMembership } from './verify.js';
import { showMainMenu } from './menu.js';
import { ensureUser } from '../db/users.js';

export async function handleStart(ctx, { isDeepLink = false } = {}) {
  const payload = String(ctx.startPayload || ctx.message?.text?.split(/\s+/)[1] || '').trim();
  const session = resetSession(ctx);
  ctx.session = session;
  const user = ctx.state.user || ensureUser(ctx.from);
  ctx.state.user = user;

  if (payload.startsWith('ref_')) {
    const ok = registerReferral(user.id, payload.slice(4));
    if (ok) await ctx.reply('👥 Kode referral diterima. Selamat datang!').catch(() => {});
  }
  if (isMaintenance() && !isAdmin(ctx.from?.id ?? ctx.chat?.id)) {
    return ctx.reply(maintenanceBannerText(), { parse_mode: 'HTML' });
  }
  if (needsVerification(user)) return showVerification(ctx, user);
  if (!(await requireMembership(ctx, user))) return undefined;
  if (payload.startsWith('buy_')) return startBuy(ctx, user, payload.slice(4));
  return showMainMenu(ctx);
}

export function registerStart(bot) {
  bot.start((ctx) => handleStart(ctx));
  bot.command('menu', (ctx) => handleStart(ctx));
}
