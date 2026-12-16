const RETRYABLE = /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ESOCKETTIMEDOUT|ECOMM|socket hang up|ECONNREFUSED|fetch failed|network|Too Many Requests|\b429\b|\b50[234]\b/i;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Jalankan panggilan jaringan (mis. Telegram API) dengan coba ulang saat koneksi putus. */
export async function retryNet(fn, { retries = 3, delayMs = 1200 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = `${err?.code || ''} ${err?.message || ''} ${err?.description || ''}`;
      if (attempt >= retries || !RETRYABLE.test(msg)) throw err;
      await sleep(delayMs * (attempt + 1));
    }
  }
  throw lastErr;
}
