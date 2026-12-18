import { config } from '../config.js';

export function rupiah(value) {
  const n = Math.round(Number(value) || 0);
  return `Rp${n.toLocaleString('id-ID')}`;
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
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i] + text[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) continue;
    if (code === 0x7f || (code >= 0x80 && code <= 0x9f)) continue;
    out += text[i];
  }
  return out;
}

export function truncate(value, max) {
  const text = sanitizeText(value);
  if (text.length <= max) return text;
  let end = Math.max(0, max - 1);
  while (end > 0 && text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) end -= 1;
  return `${text.slice(0, end)}…`;
}

export function truncateButton(value, max = 60) {
  return truncate(value, max);
}

export function tzLabel(timeZone = config.timezone) {
  if (/makassar|ujung/i.test(timeZone)) return 'WITA';
  if (/jayapura/i.test(timeZone)) return 'WIT';
  if (/jakarta|pontianak/i.test(timeZone)) return 'WIB';
  return timeZone;
}

export function formatDate(iso, { withZone = false } = {}) {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  const text = date.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: config.timezone,
  });
  return withZone ? `${text} ${tzLabel()}` : text;
}

export function formatReceiptDate(iso) {
  const date = iso ? new Date(iso) : new Date();
  if (Number.isNaN(date.getTime())) return '-';
  const day = date.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', timeZone: config.timezone }).replace(/\./g, '');
  const time = date.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: config.timezone }).replace(':', '.');
  return `${day} · ${time} ${tzLabel()}`;
}

export function formatDateShort(iso) {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return date.toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: config.timezone });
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
  return Math.max(0, Math.floor((date.getTime() - Date.now()) / 60_000));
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
  draft: { label: 'Draft', mark: '📝' },
  waiting_payment: { label: 'Menunggu pembayaran', mark: '⏳' },
  waiting_confirmation: { label: 'Menunggu konfirmasi admin', mark: '🕓' },
  awaiting_payment: { label: 'Menunggu pembayaran', mark: '⏳' },
  awaiting_confirmation: { label: 'Menunggu konfirmasi admin', mark: '🕓' },
  awaiting_provider: { label: 'Dikirim ke provider', mark: '📤' },
  processing: { label: 'Sedang diproses', mark: '⏳' },
  submit_failed: { label: 'Saldo reseller kurang (submit_failed)', mark: '⚠️' },
  waiting_balance: { label: 'Saldo reseller kurang (submit_failed)', mark: '⚠️' },
  completed: { label: 'Selesai', mark: '✅' },
  failed: { label: 'Gagal', mark: '❌' },
  refunded_to_balance: { label: 'Dana dimutasi ke saldo', mark: '💼' },
  refunded_manual: { label: 'Refund manual', mark: '↩️' },
  cancelled: { label: 'Dibatalkan', mark: '🚫' },
  expired: { label: 'Kedaluwarsa', mark: '⌛' },
  paid: { label: 'Dibayar', mark: '💳' },
  sent: { label: 'Item terkirim', mark: '📦' },
  waiting_manual: { label: 'Menunggu konfirmasi admin', mark: '🕓' },
  confirmed: { label: 'Dikonfirmasi', mark: '✅' },
  rejected: { label: 'Ditolak', mark: '❌' },
  pending: { label: 'Menunggu pembayaran', mark: '⏳' },
};

export function statusLabel(status) {
  const key = String(status || '').toLowerCase();
  const item = STATUS[key];
  return item ? `${item.mark} ${item.label}` : `ℹ️ ${status || '-'}`;
}

export function paymentMethodLabel(method) {
  const key = String(method || '').toLowerCase();
  if (key === 'balance' || key === 'saldo') return 'Saldo';
  if (key === 'manual' || key === 'transfer_manual') return 'Transfer Manual';
  if (key === 'qris' || key === 'auto') return 'QRIS Otomatis';
  return method || '-';
}

export function maskId(value) {
  const text = String(value || '');
  if (text.length <= 6) return text || '-';
  return `${text.slice(0, 3)}•••${text.slice(-3)}`;
}
