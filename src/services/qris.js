// Ambil URL gambar QRIS dari respons API (top up saldo / pembayaran).
// Bila field QR berisi halaman HTML, cari gambar QR di dalam halaman itu.
const QR_KEYS = ['qr_link', 'qr_url', 'qr_image', 'qris_link', 'qris_url', 'qr', 'payment_link', 'payment_url'];

export function qrCandidate(data) {
  for (const key of QR_KEYS) {
    const value = data?.[key];
    if (typeof value === 'string' && /^https?:\/\//i.test(value.trim())) return value.trim();
  }
  return null;
}

export async function resolveQrImage(data) {
  const url = qrCandidate(data);
  if (!url) return null;

  try {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(10_000) });
    const type = (res.headers.get('content-type') || '').toLowerCase();
    if (type.startsWith('image/')) return url;
    if (type.includes('html')) {
      const html = await res.text();
      const match =
        html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i) ||
        html.match(/<img[^>]+src=["']([^"']+)["']/i);
      if (match?.[1]) return new URL(match[1], url).toString();
    }
  } catch {
    /* coba URL apa adanya */
  }

  return url;
}
