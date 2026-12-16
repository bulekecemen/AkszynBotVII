// Rate limit sederhana per user untuk klik tombol dan pesan (anti double-tap / flood).
const buckets = new Map();

export function checkRate(key, { max = 10, windowMs = 5000 } = {}) {
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket || now - bucket.start > windowMs) {
    bucket = { start: now, count: 0 };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  if (bucket.count > max) return false;
  return true;
}

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (now - bucket.start > 60_000) buckets.delete(key);
  }
}, 60_000).unref?.();

export function rateLimitMiddleware() {
  return async (ctx, next) => {
    const userId = ctx.from?.id;
    if (!userId) return next();
    const isCallback = Boolean(ctx.callbackQuery);
    const allowed = checkRate(`${isCallback ? 'cb' : 'msg'}:${userId}`, isCallback ? { max: 12, windowMs: 4000 } : { max: 10, windowMs: 4000 });
    if (!allowed) {
      if (isCallback) {
        try {
          await ctx.answerCbQuery('Terlalu cepat. Tunggu sebentar lalu coba lagi.', { show_alert: false });
        } catch {
          /* callback lama */
        }
        return undefined;
      }
      return ctx.reply('Terlalu banyak pesan. Tunggu beberapa detik lalu coba lagi.');
    }
    return next();
  };
}
