// Error yang pasti ditolak sebelum diproses Telegram: aman diulang untuk kirim pesan.
// Error "ambigu" (socket putus setelah kirim) hanya diulang untuk edit, bukan kirim baru.
const REJECTED = /Too Many Requests|\b429\b|\b5\d\d\b|ECONNREFUSED|EAI_AGAIN|ENOTFOUND/i;
const AMBIGUOUS = /ECONNRESET|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNABORTED|EPIPE|socket hang up|fetch failed|network/i;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function errText(err) {
  return `${err?.code || ''} ${err?.message || ''} ${err?.description || ''}`;
}

/** True bila koneksi putus setelah kirim, jadi pesan mungkin sudah sampai di Telegram. */
export function isAmbiguousNetError(err) {
  const text = errText(err);
  return AMBIGUOUS.test(text) && !REJECTED.test(text);
}

/**
 * Jalankan panggilan Telegram API dengan coba ulang.
 * idempotent=true hanya untuk edit pesan (aman diulang).
 * Untuk kirim pesan/foto baru (default), hanya error yang pasti belum terkirim yang diulang.
 */
export async function retryNet(fn, { retries = 2, delayMs = 1200, idempotent = false } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const text = errText(err);
      const canRetry = idempotent ? REJECTED.test(text) || AMBIGUOUS.test(text) : REJECTED.test(text);
      if (attempt >= retries || !canRetry) throw err;
      await sleep(delayMs * (attempt + 1));
    }
  }
  throw lastErr;
}
