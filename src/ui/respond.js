import { retryNet } from '../services/netRetry.js';
import { sendPhotoBuffer } from '../services/telegramUpload.js';

const DEFAULT_TOAST = '⏳ Memuat…';

function errText(err) {
  return err?.description || err?.message || '';
}

export function extraOf(view) {
  return { parse_mode: 'HTML', disable_web_page_preview: true, ...(view?.keyboard || {}) };
}

/** Edit pesan di tempat bila berasal dari tombol; kirim pesan baru bila bukan. */
export async function respondText(ctx, view) {
  const extra = extraOf(view);
  if (ctx.callbackQuery) {
    try {
      await retryNet(() => ctx.editMessageText(view.text, extra), { idempotent: true });
      return;
    } catch (err) {
      const desc = errText(err);
      if (/message is not modified/i.test(desc)) return;
      // Pesan lama berupa foto (mis. menu dengan banner): ubah caption-nya.
      if (/no text in the message|caption/i.test(desc)) {
        try {
          const { parse_mode, ...rest } = extra;
          await retryNet(() => ctx.editMessageCaption(view.text, { parse_mode, ...rest }), { idempotent: true });
          return;
        } catch (err2) {
          if (/message is not modified/i.test(errText(err2))) return;
        }
      }
    }
  }
  await retryNet(() => ctx.reply(view.text, extra));
}

/** Ganti foto di tempat bila pesan lama berupa foto; jangan hapus pesan lama. */
export async function respondPhoto(ctx, photo, caption, keyboard, options = {}) {
  const extra = { caption, parse_mode: 'HTML', ...(keyboard || {}) };
  // Buffer lokal selalu lewat pengunggah ber-Content-Length (hindari multipart streaming Telegraf).
  if (photo && typeof photo === 'object' && Buffer.isBuffer(photo.source)) {
    const chatId = ctx.chat?.id ?? ctx.callbackQuery?.message?.chat?.id ?? ctx.message?.chat?.id;
    return sendPhotoBuffer(chatId, photo.source, {
      filename: photo.filename || options.filename || 'photo.jpg',
      contentType: options.contentType || 'image/jpeg',
      caption,
      parse_mode: 'HTML',
      reply_markup: keyboard?.reply_markup,
      retries: options.retries ?? 2,
      timeoutMs: options.timeoutMs,
      delayMs: options.delayMs,
      totalTimeoutMs: options.totalTimeoutMs,
    });
  }
  if (ctx.callbackQuery) {
    try {
      const media = { type: 'photo', media: photo, caption, parse_mode: 'HTML' };
      await retryNet(() => ctx.editMessageMedia(media, keyboard?.reply_markup ? { reply_markup: keyboard.reply_markup } : undefined), { idempotent: true });
      return;
    } catch (err) {
      if (/message is not modified/i.test(errText(err))) return;
    }
  }
  await retryNet(() => ctx.replyWithPhoto(photo, extra));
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
      if (/message is not modified/i.test(errText(err))) return;
      // Pesan lama berupa foto: ganti caption dengan versi teks (tabel tetap tampil).
      if (fallbackText && /no text in the message|caption/i.test(errText(err))) {
        try {
          await ctx.editMessageCaption(fallbackText, { parse_mode: 'HTML', disable_web_page_preview: true, ...(reply_markup ? { reply_markup } : {}) });
          return;
        } catch (err2) {
          if (/message is not modified/i.test(errText(err2))) return;
        }
      }
      // Jangan kirim pesan baru saat edit gagal: ganti teks di tempat sebagai fallback.
      if (fallbackText) return respondText(ctx, { text: fallbackText, keyboard });
      return;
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
    console.error('[rich] gagal kirim rich message:', errText(err) || err);
  }
  if (fallbackText) return respondText(ctx, { text: fallbackText, keyboard });
}

/** Toast kecil di atas tombol; alert popup bila alert=true. */
export async function answerCb(ctx, text, alert = false) {
  const toast = text === undefined || text === null || text === '' ? DEFAULT_TOAST : text;
  try {
    await ctx.answerCbQuery(toast, alert ? { show_alert: true } : undefined);
  } catch {
    /* callback sudah dijawab */
  }
}

export async function editOrReply(ctx, text, keyboard) {
  return respondText(ctx, { text, keyboard });
}
