// Ambil gambar QRIS dari respons SekaliPay (POST /v1/balance).
// Sumber QR hanya gambar dari link QR (qr_link) SekaliPay; payment_link bukan QR.
// Gambar diunduh apa adanya dari SekaliPay lalu dikirim sebagai dokumen (file asli)
// ke Telegram lewat sendDocument, tanpa kompresi dan tanpa digambar ulang, supaya
// QR yang tampil persis gambar dari SekaliPay.


const QR_KEYS = ['qr_link', 'qr_url', 'qr_image', 'qris_link', 'qris_url', 'qr'];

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
  const url = qrCandidate(data);
  if (!url) return null;
  // QR diambil langsung dari link qr_link SekaliPay, tidak digambar ulang.
  try {
    return await downloadImage(url);
  } catch (err) {
    console.error('[qris] gagal unduh gambar QR:', err?.message || err);
    return null;
  }
}

