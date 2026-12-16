import https from 'node:https';
import crypto from 'node:crypto';
import { config } from '../config.js';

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
          const err = new Error(description);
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
    timeoutMs = 30000,
    delayMs = 1500,
  } = options;
  const token = config.botToken;
  if (!token) throw new Error('BOT_TOKEN belum diisi.');
  const fields = { chat_id: chatId, caption, parse_mode, reply_markup };
  const { boundary, body } = buildMultipart(fields, 'photo', filename, contentType, buffer);
  const pathname = `/bot${token}/sendPhoto`;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await requestOnce(pathname, body, boundary, timeoutMs);
    } catch (err) {
      lastErr = err;
      if (attempt >= retries || !retryable(err)) throw err;
      await sleep(delayMs * (attempt + 1));
    }
  }
  throw lastErr;
}
