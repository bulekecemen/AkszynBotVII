// Ambil gambar QRIS dari respons SekaliPay (POST /v1/balance).
// Sumber QR hanya field QR (qr_link) dari SekaliPay; payment_link bukan QR.
// Bila qr_link berupa halaman HTML, ambil gambar QR di dalam halaman itu.
const QR_KEYS = ['qr_link', 'qr_url', 'qr_image', 'qris_link', 'qris_url', 'qr'];

export function qrCandidate(data) {
  for (const key of QR_KEYS) {
    const value = data?.[key];
    if (typeof value === 'string' && /^https?:\/\//i.test(value.trim())) return value.trim();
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
    if (!src || src.startsWith('data:')) continue;
    const lower = tag.toLowerCase();
    let score = 0;
    if (/qr|qris/.test(lower)) score += 2;
    if (/logo|icon|avatar|banner|brand|favicon|sprite|headline|hero/.test(lower)) score -= 3;
    if (/qr|qris/.test(src.toLowerCase())) score += 2;
    if (/logo|icon|avatar|banner|brand|favicon|sprite/.test(src.toLowerCase())) score -= 3;
    candidates.push({ src, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates.find((c) => c.score > 0);
  if (!best) return null;
  try {
    return new URL(best.src, baseUrl).toString();
  } catch {
    return null;
  }
}

function looksLikeImageUrl(url) {
  return /\.(png|jpe?g|webp|gif)(\?|#|$)/i.test(String(url || ''));
}

export async function resolveQrImage(data) {
  const url = qrCandidate(data);
  if (!url) return null;

  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: { Accept: 'image/*,text/html;q=0.9,*/*;q=0.1' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const type = (res.headers.get('content-type') || '').toLowerCase();
    if (type.startsWith('image/')) return url;
    if (type.includes('html')) {
      const html = await res.text();
      return extractQrImageFromHtml(html, res.url || url);
    }
    return null;
  } catch {
    // Bila server bot gagal mengambil URL, kirim URL hanya jika jelas file gambar.
    return looksLikeImageUrl(url) ? url : null;
  }
}
