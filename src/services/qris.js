// Ambil gambar QRIS dari respons SekaliPay (POST /v1/balance).
// Sumber QR hanya field QR (qr_link) dari SekaliPay; payment_link bukan QR.
// Gambar diunduh dari SekaliPay lalu dikirim sebagai file ke Telegram,
// supaya QR yang tampil persis gambar dari SekaliPay (bukan cache URL Telegram).
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { encodeQr } from './qrEncode.js';

const require = createRequire(import.meta.url);
let canvasLib = null;
function loadCanvas() {
  if (canvasLib !== null) return canvasLib;
  try {
    canvasLib = require('@napi-rs/canvas');
  } catch (err) {
    console.warn('[qris] @napi-rs/canvas tidak tersedia:', err.message);
    canvasLib = false;
  }
  return canvasLib;
}

const QR_KEYS = ['qr_link', 'qr_url', 'qr_image', 'qris_link', 'qris_url', 'qr'];
const QR_STRING_KEYS = ['qr_string', 'qr_content', 'qr_payload', 'qr_data'];

/** Ambil string QRIS (EMVCo) dari SekaliPay, mis. field qr_string. */
export function qrStringCandidate(data) {
  for (const key of QR_STRING_KEYS) {
    const value = data?.[key];
    if (typeof value !== 'string') continue;
    const v = value.trim();
    if (v.length >= 20 && !/^https?:\/\//i.test(v) && !/^data:image\//i.test(v)) return v;
  }
  return null;
}

/** Gambar QR dibuat sendiri dari qr_string SekaliPay (isinya persis dari provider). */
async function renderQrPng(text) {
  const canvas = loadCanvas();
  if (!canvas) throw new Error('canvas tidak tersedia');
  const { size, modules } = encodeQr(text);
  const margin = 4;
  const total = size + margin * 2;
  const scale = Math.max(4, Math.floor(720 / total));
  const dim = total * scale;
  const canvasEl = canvas.createCanvas(dim, dim);
  const ctx = canvasEl.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, dim, dim);
  ctx.fillStyle = '#000000';
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (modules[y][x]) ctx.fillRect((x + margin) * scale, (y + margin) * scale, scale, scale);
    }
  }
  return canvasEl.toBuffer('image/png');
}

export function qrCandidate(data) {
  for (const key of QR_KEYS) {
    const value = data?.[key];
    if (typeof value !== 'string') continue;
    const v = value.trim();
    if (/^https?:\/\//i.test(v) || /^data:image\//i.test(v)) return v;
    if (v.startsWith('//')) return `https:${v}`;
  }
  return null;
}

function decodeHtmlAttr(value) {
  return String(value || '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

/** Cari <img> yang benar-benar QR di halaman pembayaran SekaliPay (bukan logo/ikon). */
export function extractQrImageFromHtml(html, baseUrl) {
  const tags = String(html || '').match(/<img\b[^>]*>/gi) || [];
  const candidates = [];
  for (const tag of tags) {
    const srcMatch = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(tag);
    const src = decodeHtmlAttr((srcMatch?.[1] || srcMatch?.[2] || srcMatch?.[3] || '').trim());
    if (!src) continue;
    const isDataImage = /^data:image\//i.test(src);
    if (!isDataImage && !/^(https?:)?\/\//i.test(src) && !src.startsWith('/')) continue;
    const lower = tag.toLowerCase();
    let score = 0;
    if (/qr|qris/.test(lower)) score += 2;
    if (/logo|icon|avatar|banner|brand|favicon|sprite|headline|hero/.test(lower)) score -= 3;
    if (/qr|qris/.test(src.toLowerCase())) score += 2;
    if (/logo|icon|avatar|banner|brand|favicon|sprite/.test(src.toLowerCase())) score -= 3;
    // Gambar QR asli biasanya besar; logo/ikon kecil.
    const dims = /(?:width|height)\s*=\s*["']?(\d+)/gi;
    let m;
    let big = false;
    while ((m = dims.exec(tag))) {
      if (Number(m[1]) >= 180) big = true;
    }
    if (big) score += 2;
    candidates.push({ src, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates.find((c) => c.score > 0);
  if (!best) return null;
  if (/^data:image\//i.test(best.src)) return best.src;
  try {
    return new URL(best.src, baseUrl).toString();
  } catch {
    return null;
  }
}

function dataUriToImage(uri) {
  const m = /^data:(image\/[a-z0-9.+-]+)(?:;[^,]*)?;base64,(.+)$/i.exec(uri);
  if (!m) return null;
  try {
    const buffer = Buffer.from(m[2], 'base64');
    if (!buffer.length) return null;
    return { source: buffer, contentType: m[1].toLowerCase(), filename: `qris.${m[1].toLowerCase() === 'image/png' ? 'png' : 'jpg'}` };
  } catch {
    return null;
  }
}

function imageExtension(contentType) {
  if (contentType.includes('png')) return 'png';
  if (contentType.includes('webp')) return 'webp';
  if (contentType.includes('gif')) return 'gif';
  return 'jpg';
}

async function downloadImage(url, depth = 0) {
  if (/^data:image\//i.test(url)) return dataUriToImage(url);
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { Accept: 'image/*,text/html;q=0.9,*/*;q=0.1' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  const type = (res.headers.get('content-type') || '').toLowerCase().split(';')[0].trim();
  if (type.startsWith('image/')) {
    const buffer = Buffer.from(await res.arrayBuffer());
    if (!buffer.length) return null;
    return { source: buffer, contentType: type, filename: `qris.${imageExtension(type)}`, finalUrl: res.url || url };
  }
  if (type.includes('html') && depth < 2) {
    const html = await res.text();
    const img = extractQrImageFromHtml(html, res.url || url);
    if (!img) return null;
    return downloadImage(img, depth + 1);
  }
  return null;
}

/** Ambil gambar QR dari SekaliPay dan kembalikan buffer siap kirim ke Telegram. */
export async function resolveQrImage(data) {
  const qrStr = qrStringCandidate(data);
  const url = qrCandidate(data);
  // LOG SEMENTARA: catat field QR dari respons SekaliPay untuk cek gambar mana yang dikirim.
  console.log('[qris-debug] resolveQrImage fields:', JSON.stringify({ qr_link: data?.qr_link ?? null, qr_string: qrStr ? `${qrStr.slice(0, 48)}...[${qrStr.length}]` : null }));
  if (qrStr) {
    try {
      const buffer = await renderQrPng(qrStr);
      const sha = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16);
      console.log('[qris-debug] Gambar QR dibuat dari qr_string:', JSON.stringify({ bytes: buffer.length, sha256_16: sha }));
      return { source: buffer, contentType: 'image/png', filename: 'qris.png' };
    } catch (err) {
      console.log('[qris-debug] Gagal render qr_string:', err?.message || err);
    }
  }
  if (!url) {
    console.log('[qris-debug] QR tidak ditemukan di respons (qr_string/qr_link kosong).');
    return null;
  }
  try {
    const img = await downloadImage(url);
    if (!img) {
      console.log('[qris-debug] Gagal unduh gambar QR dari:', url);
      return null;
    }
    const sha = crypto.createHash('sha256').update(img.source).digest('hex').slice(0, 16);
    console.log('[qris-debug] Gambar QR dikirim:', JSON.stringify({ url, finalUrl: img.finalUrl || url, contentType: img.contentType, bytes: img.source.length, sha256_16: sha }));
    return img;
  } catch (err) {
    console.log('[qris-debug] Error unduh QR:', url, err?.message || err);
    return null;
  }
}
