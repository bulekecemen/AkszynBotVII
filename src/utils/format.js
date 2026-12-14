export function rupiah(value) {
  const n = Number(value) || 0;
  return `Rp ${n.toLocaleString('id-ID')}`;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function truncate(value, max) {
  const text = String(value ?? '');
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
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
