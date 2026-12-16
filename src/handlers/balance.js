import { handleBalanceCallback, handleTopupPhoto, handleTopupText, showBalance } from '../scenes/topupSaldo.js';

export { showBalance };

export async function handleBalanceText(ctx, session, user, text) {
  return handleTopupText(ctx, session, user, text);
}

export async function handleBalanceCb(ctx, session, user, parts) {
  return handleBalanceCallback(ctx, session, user, parts);
}

export async function handleBalancePhoto(ctx, session) {
  return handleTopupPhoto(ctx, session);
}
