export function rupiah(value) {
  const n = Number(value) || 0;
  return `Rp ${n.toLocaleString('id-ID')}`;
}

export function escapeHtml(value) {
  return sanitizeText(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Buang karakter yang tidak valid UTF-8 (surrogate tunggal, control char)
// agar Telegram tidak menolak payload dengan "must be encoded in UTF-8".
export function sanitizeText(value) {
  const text = String(value ?? '');
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    // Surrogate tinggi tanpa pasangan -> buang.
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i += 1;
      }
      continue;
    }
    // Surrogate rendah tanpa pasangan -> buang.
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    // Buang control char kecuali tab/newline.
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) continue;
    // Buang DEL dan control C1.
    if (code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue;
    out += text[i];
  }
  return out;
}

export function truncate(value, max) {
  const text = sanitizeText(value);
  if (text.length <= max) return text;
  // Potong di batas code point agar tidak membelah surrogate pair.
  let end = Math.max(0, max - 1);
  while (end > 0 && text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) {
    end -= 1;
  }
  return `${text.slice(0, end)}…`;
}

export function truncateButton(value, max = 60) {
  return truncate(value, max);
}

export function formatDate(iso) {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return date.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Jakarta',
  });
}

export function formatDateShort(iso) {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return date.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Asia/Jakarta',
  });
}

export function formatUptime(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}h ${m}m ${s}s`;
}

export function minutesLeft(iso) {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const diff = Math.floor((date.getTime() - Date.now()) / 60_000);
  return Math.max(0, diff);
}

export function chunk(rows, size) {
  const out = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

export function slugify(value) {
  return String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

export const STATUS = {
  pending: { label: 'Menunggu pembayaran', mark: '⏳' },
  paid: { label: 'Dibayar / diproses', mark: '💳' },
  completed: { label: 'Selesai', mark: '✅' },
  sent: { label: 'Item terkirim', mark: '📦' },
  processing: { label: 'Sedang diproses', mark: '⏳' },
  'in progress': { label: 'Sedang diproses', mark: '⏳' },
  failed: { label: 'Gagal', mark: '❌' },
  canceled: { label: 'Dibatalkan', mark: '🚫' },
  refunded: { label: 'Dana dikembalikan', mark: '↩️' },
  partial: { label: 'Sebagian selesai', mark: '◐' },
};

export function statusLabel(status) {
  const key = String(status || '').toLowerCase();
  const item = STATUS[key];
  return item ? `${item.mark} ${item.label}` : `ℹ️ ${status || '-'}`;
}
