import https from 'node:https';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { resolveQrImage } from './qris.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function errText(err) {
  return `${err?.code || ''} ${err?.message || ''} ${err?.description || ''}`;
}

function retryable(err) {
  return /socket hang up|ECONNRESET|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNABORTED|EPIPE|EAI_AGAIN|ENOTFOUND|5\d\d/i.test(errText(err));
}

function buildMultipart(fields, fileField, filename, contentType, fileBuffer) {
  const boundary = `----Telgaram${crypto.randomBytes(16).toString('hex')}`;
  const chunks = [];
  const pushText = (name, value) => {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  };
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === '') continue;
    pushText(name, typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`));
  chunks.push(fileBuffer);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { boundary, body: Buffer.concat(chunks) };
}

function requestOnce(pathname, body, boundary, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: 'api.telegram.org',
        path: pathname,
        method: 'POST',
        agent: false,
        headers: {
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': body.length,
          Connection: 'close',
        },
      },
      (res) => {
        const parts = [];
        res.on('data', (chunk) => parts.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(parts).toString('utf8');
          let data = null;
          try {
            data = JSON.parse(raw);
          } catch {
            /* respons bukan JSON */
          }
          if (data?.ok) return resolve(data.result);
          const description = data?.description || raw.slice(0, 200) || `HTTP ${res.statusCode}`;
          const err = new Error(`${res.statusCode || ''} ${description}`.trim());
          err.description = description;
          err.statusCode = res.statusCode;
          return reject(err);
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(Object.assign(new Error('request timeout'), { code: 'ETIMEDOUT' }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * Kirim foto buffer ke Telegram lewat multipart yang di-buffer penuh (ada Content-Length).
 * Telegraf memakai multipart streaming + header keep-alive yang di jaringan seluler
 * sering berakhir "socket hang up". Di sini koneksi ditutup bersih dan dicoba ulang.
 */
export async function sendPhotoBuffer(chatId, buffer, options = {}) {
  const {
    filename = 'photo.jpg',
    contentType = 'image/jpeg',
    caption = '',
    parse_mode = 'HTML',
    reply_markup,
    retries = 2,
    timeoutMs = 15000,
    delayMs = 1200,
    totalTimeoutMs = 45000,
  } = options;
  const token = config.botToken;
  if (!token) throw new Error('BOT_TOKEN belum diisi.');
  return sendBuffer('sendPhoto', 'photo', chatId, buffer, {
    filename, contentType, caption, parse_mode, reply_markup, retries, timeoutMs, delayMs, totalTimeoutMs,
  });
}

/**
 * Kirim file asli tanpa kompresi Telegram (sendDocument). Dipakai untuk gambar QRIS
 * agar byte gambar dari SekaliPay tidak diubah/dikompresi dan QR tetap bisa discan.
 */
export async function sendDocumentBuffer(chatId, buffer, options = {}) {
  const {
    filename = 'qris.png',
    contentType = 'image/png',
    caption = '',
    parse_mode = 'HTML',
    reply_markup,
    retries = 2,
    timeoutMs = 15000,
    delayMs = 1200,
    totalTimeoutMs = 45000,
  } = options;
  return sendBuffer('sendDocument', 'document', chatId, buffer, {
    filename, contentType, caption, parse_mode, reply_markup, retries, timeoutMs, delayMs, totalTimeoutMs,
  });
}

function requestJson(pathname, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload));
    const req = https.request(
      {
        hostname: 'api.telegram.org',
        path: pathname,
        method: 'POST',
        agent: false,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': body.length,
          Connection: 'close',
        },
      },
      (res) => {
        const parts = [];
        res.on('data', (chunk) => parts.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(parts).toString('utf8');
          let data = null;
          try {
            data = JSON.parse(raw);
          } catch {
            /* respons bukan JSON */
          }
          if (data?.ok) return resolve(data.result);
          const description = data?.description || raw.slice(0, 200) || `HTTP ${res.statusCode}`;
          const err = new Error(`${res.statusCode || ''} ${description}`.trim());
          err.description = description;
          err.statusCode = res.statusCode;
          return reject(err);
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(Object.assign(new Error('request timeout'), { code: 'ETIMEDOUT' }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * Kirim gambar QR sebagai dokumen tanpa kompresi Telegram (sendPhoto mengompres
 * gambar sehingga QR jadi buram). Utama: gambar ulang dari qr_string SekaliPay,
 * atau unduh gambar asli qr_link. Cadangan: kirim langsung dari URL qr_link.
 */
export async function sendQrImage(chatId, qrUrl, data, options = {}) {
  let firstErr;
  if (data) {
    try {
      const img = await resolveQrImage(data);
      if (img?.source?.length) {
        return await sendDocumentBuffer(chatId, img.source, {
          filename: img.filename || 'qris.png',
          contentType: img.contentType || 'image/png',
          ...options,
        });
      }
    } catch (err) {
      firstErr = err;
    }
  }
  if (qrUrl) {
    try {
      return await sendPhotoUrl(chatId, qrUrl, options);
    } catch (err) {
      firstErr ||= err;
    }
  }
  throw firstErr || new Error('Gambar QR tidak tersedia.');
}

/**
 * Kirim foto langsung dari URL (mis. qr_link SekaliPay) tanpa mengunduh atau
 * mengubah gambar di bot. Telegram yang mengambil gambar dari URL aslinya.
 */
export async function sendPhotoUrl(chatId, photoUrl, options = {}) {
  const {
    caption = '',
    parse_mode = 'HTML',
    reply_markup,
    retries = 2,
    timeoutMs = 15000,
    delayMs = 1200,
    totalTimeoutMs = 45000,
  } = options;
  const token = config.botToken;
  if (!token) throw new Error('BOT_TOKEN belum diisi.');
  const payload = { chat_id: chatId, photo: photoUrl };
  if (caption) payload.caption = caption;
  if (parse_mode) payload.parse_mode = parse_mode;
  if (reply_markup) payload.reply_markup = reply_markup;
  const pathname = `/bot${token}/sendPhoto`;
  const deadline = Date.now() + totalTimeoutMs;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 500) break;
    try {
      return await requestJson(pathname, payload, Math.min(timeoutMs, remaining));
    } catch (err) {
      lastErr = err;
      const waitMs = delayMs * (attempt + 1);
      if (attempt >= retries || !retryable(err) || Date.now() + waitMs >= deadline) throw err;
      await sleep(waitMs);
    }
  }
  throw lastErr || Object.assign(new Error('request timeout'), { code: 'ETIMEDOUT' });
}

async function sendBuffer(method, fileField, chatId, buffer, options) {
  const {
    filename, contentType, caption, parse_mode, reply_markup,
    retries, timeoutMs, delayMs, totalTimeoutMs,
  } = options;
  const token = config.botToken;
  if (!token) throw new Error('BOT_TOKEN belum diisi.');
  const fields = { chat_id: chatId, caption, parse_mode, reply_markup };
  const { boundary, body } = buildMultipart(fields, fileField, filename, contentType, buffer);
  const pathname = `/bot${token}/${method}`;
  const deadline = Date.now() + totalTimeoutMs;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 500) break;
    try {
      return await requestOnce(pathname, body, boundary, Math.min(timeoutMs, remaining));
    } catch (err) {
      lastErr = err;
      const waitMs = delayMs * (attempt + 1);
      if (attempt >= retries || !retryable(err) || Date.now() + waitMs >= deadline) throw err;
      await sleep(waitMs);
    }
  }
  throw lastErr || Object.assign(new Error('request timeout'), { code: 'ETIMEDOUT' });
}
