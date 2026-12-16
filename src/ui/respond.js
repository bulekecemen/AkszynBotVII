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

export async function respondRich(ctx, { html, fallbackText, keyboard }) {
  const reply_markup = keyboard?.reply_markup;
  const extra = reply_markup ? { reply_markup } : {};
  const chatId = ctx.chat?.id ?? ctx.callbackQuery?.message?.chat?.id;
  if (ctx.callbackQuery?.message) {
    try {
      await ctx.telegram.callApi('editMessageText', {
        chat_id: ctx.callbackQuery.message.chat.id,
        message_id: ctx.callbackQuery.message.message_id,
        rich_message: { html },
        ...extra,
      });
      return;
    } catch (err) {
      if (/message is not modified/i.test(err?.description || err?.message || '')) return;
    }
  }
  try {
    await ctx.telegram.callApi('sendRichMessage', {
      chat_id: chatId,
      rich_message: { html },
      ...extra,
    });
    return;
  } catch (err) {
    console.error('[rich] gagal kirim rich message:', err?.description || err?.message || err);
  }
  if (fallbackText) return respondText(ctx, { text: fallbackText, keyboard });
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
