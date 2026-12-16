export function extraOf(view) {
  return { parse_mode: 'HTML', disable_web_page_preview: true, ...(view?.keyboard || {}) };
}

/** Edit pesan bila berasal dari tombol; kirim pesan baru bila bukan. */
export async function respondText(ctx, view) {
  if (ctx.callbackQuery) {
    try {
      await ctx.editMessageText(view.text, extraOf(view));
      return;
    } catch (err) {
      if (/message is not modified/i.test(err?.description || '')) return;
    }
  }
  await ctx.reply(view.text, extraOf(view));
}

export async function respondPhoto(ctx, photo, caption, keyboard) {
  const extra = { caption, parse_mode: 'HTML', ...(keyboard || {}) };
  if (ctx.callbackQuery) {
    try {
      await ctx.deleteMessage().catch(() => {});
    } catch {
      /* abaikan */
    }
  }
  await ctx.replyWithPhoto(photo, extra);
}

export async function answerCb(ctx, text, alert = false) {
  try {
    await ctx.answerCbQuery(text, alert ? { show_alert: true } : undefined);
  } catch {
    /* callback lama */
  }
}

export async function editOrReply(ctx, text, keyboard) {
  return respondText(ctx, { text, keyboard });
}
