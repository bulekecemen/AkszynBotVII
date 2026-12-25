import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { getSetting } from '../db/settings.js';
import { getDb } from '../db/index.js';
import { updateOrder } from '../db/orders.js';
import { sendPhotoBuffer } from './telegramUpload.js';
import { storeSettings, storeName } from './settings.js';
import { attachTopupProof } from './topup.js';
import { escapeHtml, formatDate, formatReceiptDate, paymentMethodLabel, rupiah, statusLabel, truncate } from '../ui/format.js';

const require = createRequire(import.meta.url);
let canvasLib = null;
let fontsReady = false;

function loadCanvas() {
  if (canvasLib !== null) return canvasLib;
  try {
    canvasLib = require('@napi-rs/canvas');
  } catch (err) {
    console.warn('[receipt] @napi-rs/canvas tidak tersedia, pakai struk teks:', err.message);
    canvasLib = false;
  }
  return canvasLib;
}

function registerFonts() {
  if (fontsReady) return fontsReady === true;
  const canvas = loadCanvas();
  if (!canvas) return false;
  try {
    const pkgDir = path.dirname(require.resolve('@fontsource/inter/package.json'));
    const filesDir = path.join(pkgDir, 'files');
    const map = [
      ['Inter', 'inter-latin-400-normal'],
      ['InterSemi', 'inter-latin-600-normal'],
      ['InterBold', 'inter-latin-700-normal'],
      ['InterExtra', 'inter-latin-800-normal'],
    ];
    for (const [family, base] of map) {
      const woff2 = path.join(filesDir, `${base}.woff2`);
      const woff = path.join(filesDir, `${base}.woff`);
      const file = fs.existsSync(woff2) ? woff2 : fs.existsSync(woff) ? woff : null;
      if (!file) continue;
      canvas.GlobalFonts.registerFromPath(file, family);
    }
    fontsReady = true;
  } catch (err) {
    console.warn('[receipt] gagal memuat font Inter:', err.message);
    fontsReady = false;
  }
  return fontsReady === true || Boolean(fontsReady);
}

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function fitFont(ctx, text, maxWidth, size, family) {
  let fontPx = size;
  for (let i = 0; i < 40; i += 1) {
    ctx.font = `${fontPx}px ${family}`;
    if (ctx.measureText(String(text)).width <= maxWidth) break;
    fontPx -= 2;
    if (fontPx < 16) break;
  }
  return fontPx;
}

function dashedLine(ctx, x1, x2, y, color = '#9aa1bd', dash = [14, 12]) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.restore();
}

function solidLine(ctx, x1, x2, y, color = '#e6e8f1', width = 2) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.restore();
}

function hexToRgba(hex, alpha) {
  const clean = String(hex || '#5b3df5').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean.padEnd(6, '0').slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16) || 91;
  const g = parseInt(full.slice(2, 4), 16) || 61;
  const b = parseInt(full.slice(4, 6), 16) || 245;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function drawBackground(ctx, W, H, theme) {
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#120b33');
  bg.addColorStop(0.45, '#1b0d52');
  bg.addColorStop(1, '#07173f');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const glow = (cx, cy, r, color, alpha) => {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, hexToRgba(color, alpha));
    g.addColorStop(1, hexToRgba(color, 0));
    ctx.fillStyle = g;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  };
  glow(120, 420, 420, theme, 0.75);
  glow(60, 1100, 360, '#7a3cff', 0.65);
  glow(1020, 220, 360, '#1cc8ff', 0.5);
  glow(980, 820, 380, '#1a6dff', 0.4);

  // Pita diagonal cyan di kanan atas
  ctx.save();
  ctx.translate(880, 250);
  ctx.rotate(-0.62);
  const band = ctx.createLinearGradient(0, -30, 0, 30);
  band.addColorStop(0, 'rgba(34, 211, 238, 0)');
  band.addColorStop(0.5, 'rgba(34, 211, 238, 0.55)');
  band.addColorStop(1, 'rgba(34, 211, 238, 0)');
  ctx.fillStyle = band;
  ctx.fillRect(-420, -26, 840, 52);
  ctx.restore();

  // Pita ungu diagonal kiri bawah
  ctx.save();
  ctx.translate(120, 1080);
  ctx.rotate(-0.62);
  const band2 = ctx.createLinearGradient(0, -26, 0, 26);
  band2.addColorStop(0, 'rgba(190, 80, 255, 0)');
  band2.addColorStop(0.5, 'rgba(200, 90, 255, 0.55)');
  band2.addColorStop(1, 'rgba(190, 80, 255, 0)');
  ctx.fillStyle = band2;
  ctx.fillRect(-360, -24, 720, 48);
  ctx.restore();

  // Titik-titik halus
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  for (let y = 80; y < H; y += 46) {
    for (let x = 40; x < W; x += 46) {
      if ((x + y) % 92 === 0) ctx.fillRect(x, y, 3, 3);
    }
  }
  // Bintang kecil
  const stars = [[330, 90, 6], [700, 60, 4], [980, 1300, 5], [230, 980, 5], [80, 760, 4], [520, 1320, 4]];
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  for (const [sx, sy, sr] of stars) {
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawLogo(ctx, logoImage, cx, cy, r) {
  if (logoImage) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(logoImage, cx - r, cy - r, r * 2, r * 2);
    ctx.restore();
    return;
  }
  // Koin emas dengan ikon petir (logo default)
  const g = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  g.addColorStop(0, '#ffe17a');
  g.addColorStop(0.5, '#f6b21b');
  g.addColorStop(1, '#d97a06');
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = '#c26700';
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, r - 14, 0, Math.PI * 2);
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.stroke();

  // Petir
  ctx.beginPath();
  const s = r / 58;
  ctx.moveTo(cx + 8 * s, cy - 34 * s);
  ctx.lineTo(cx - 18 * s, cy + 2 * s);
  ctx.lineTo(cx - 2 * s, cy + 2 * s);
  ctx.lineTo(cx - 10 * s, cy + 34 * s);
  ctx.lineTo(cx + 20 * s, cy - 6 * s);
  ctx.lineTo(cx + 2 * s, cy - 6 * s);
  ctx.closePath();
  ctx.fillStyle = '#fffbe6';
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#b85f00';
  ctx.stroke();
  ctx.restore();
}

function drawPill(ctx, x, y, w, h, text, bg, fg = '#ffffff') {
  roundRect(ctx, x, y, w, h, h / 2);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `18px InterBold`;
  ctx.font = `30px InterBold`;
  ctx.fillText(text, x + w / 2, y + h / 2 + 2);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}

/**
 * Render struk digital gaya Canva (1080x1350 PNG) mengikuti templat contoh:
 * latar ungu/biru, kartu putih, logo koin + nama toko, judul BUKTI PEMESANAN,
 * nomor & tanggal, baris layanan/tujuan/qty/metode, total dibayar, footer kontak.
 */
export function renderReceiptImage({ order, settings = storeSettings(), logoBuffer = null }) {
  const canvas = loadCanvas();
  if (!canvas) return null;
  if (!registerFonts()) return null;

  const W = 1080;
  const H = 1350;
  const canvasEl = canvas.createCanvas(W, H);
  const ctx = canvasEl.getContext('2d');
  const theme = settings.receiptColor || '#5b3df5';

  drawBackground(ctx, W, H, theme);

  // Kartu putih
  const card = { x: 96, y: 78, w: 888, h: 1194, r: 58 };
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 50;
  ctx.shadowOffsetY = 18;
  roundRect(ctx, card.x, card.y, card.w, card.h, card.r);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.restore();

  // Kilau tipis di kartu
  const sheen = ctx.createLinearGradient(card.x, card.y, card.x + card.w, card.y + card.h);
  sheen.addColorStop(0, 'rgba(255,255,255,0)');
  sheen.addColorStop(0.6, 'rgba(240, 242, 255, 0.55)');
  sheen.addColorStop(1, 'rgba(235, 238, 255, 0)');
  ctx.save();
  roundRect(ctx, card.x, card.y, card.w, card.h, card.r);
  ctx.clip();
  ctx.fillStyle = sheen;
  ctx.fillRect(card.x, card.y, card.w, card.h);
  ctx.restore();

  let logoImage = null;
  if (logoBuffer) {
    try {
      logoImage = new canvas.Image();
      logoImage.src = logoBuffer;
    } catch {
      logoImage = null;
    }
  }

  // Header: logo + nama toko + tagline
  const store = String(settings.storeName || storeName() || 'Topup Store').toUpperCase();
  drawLogo(ctx, logoImage, 388, 232, 54);

  ctx.fillStyle = '#0f1740';
  fitFont(ctx, store, 500, 60, 'InterExtra');
  ctx.fillText(store, 470, 232);

  const tagline = String(getSetting('store_tagline', 'Bot Top-Up Game, SMM & Voucher') || 'Bot Top-Up Game, SMM & Voucher');
  ctx.fillStyle = '#3c4668';
  fitFont(ctx, tagline, 480, 26, 'Inter');
  ctx.fillText(tagline, 472, 274);

  // Judul
  ctx.textAlign = 'center';
  ctx.fillStyle = '#0f1740';
  fitFont(ctx, 'BUKTI PEMESANAN', 740, 58, 'InterExtra');
  ctx.fillText('BUKTI PEMESANAN', W / 2, 394);

  ctx.fillStyle = '#4a5478';
  const meta = `No. #${order.id} · ${formatReceiptDate(order.completed_at || order.paid_at || order.created_at)}`;
  fitFont(ctx, meta, 740, 29, 'Inter');
  ctx.fillText(meta, W / 2, 448);
  ctx.textAlign = 'left';

  dashedLine(ctx, 152, 928, 488);

  // Baris detail
  const rows = [];
  const serviceName = `${order.qty > 1 ? `${order.qty} × ` : ''}${order.service_name || '-'}`;
  rows.push(['Layanan', serviceName]);
  rows.push(['Tujuan', order.destination || '-']);
  const unit = order.qty > 1 ? `${order.qty} × ${rupiah(order.sell_amount / order.qty)}` : '1';
  rows.push(['Qty', unit]);
  const method = paymentMethodLabel(order.payment_method);
  rows.push(['Metode Bayar', method]);

  const left = 152;
  const right = 928;
  const rowHeight = 86;
  let y = 550;
  for (const [index, [label, value]] of rows.entries()) {
    ctx.fillStyle = '#2b3355';
    ctx.font = '35px InterSemi';
    ctx.fillText(label, left, y);
    ctx.fillStyle = '#0f1740';
    const isMethod = index === rows.length - 1;
    const valueMax = isMethod ? 250 : 520;
    ctx.textAlign = 'right';
    fitFont(ctx, String(value), valueMax, isMethod ? 32 : 35, 'InterBold');
    ctx.fillText(String(value), isMethod ? right - 252 : right, y);
    ctx.textAlign = 'left';
    if (index < rows.length - 1) solidLine(ctx, left, right, y + 30, '#eceef5', 2);
    y += rowHeight;
  }

  // Badge status di kanan baris Metode Bayar
  const statusDone = order.status === 'completed';
  const pillText = statusDone ? 'SELESAI' : statusLabel(order.status).replace(/^\S+\s/, '').toUpperCase();
  const pillColors = statusDone
    ? ['#22b14c', '#2ed164']
    : order.status === 'failed'
      ? ['#d84040', '#ef5a5a']
      : ['#e08a00', '#f5ad2b'];
  const pillW = 196;
  const pillH = 58;
  const pillX = right - pillW;
  const pillY = 550 + rowHeight * 3 - 42;
  const pillGrad = ctx.createLinearGradient(pillX, 0, right, 0);
  pillGrad.addColorStop(0, pillColors[0]);
  pillGrad.addColorStop(1, pillColors[1]);
  roundRect(ctx, pillX, pillY, pillW, pillH, pillH / 2);
  ctx.fillStyle = pillGrad;
  ctx.fill();
  if (statusDone) {
    // Ikon centang digambar manual karena font tidak punya glyph ✓.
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const cx = pillX + 28;
    const cy = pillY + pillH / 2;
    ctx.beginPath();
    ctx.moveTo(cx - 11, cy + 1);
    ctx.lineTo(cx - 3, cy + 9);
    ctx.lineTo(cx + 12, cy - 9);
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = '#ffffff';
    ctx.font = '27px InterExtra';
    ctx.textAlign = 'left';
    ctx.fillText(pillText, pillX + 48, pillY + 39);
  } else {
    ctx.fillStyle = '#ffffff';
    fitFont(ctx, pillText, pillW - 28, 25, 'InterExtra');
    ctx.textAlign = 'center';
    ctx.fillText(pillText, pillX + pillW / 2, pillY + 38);
    ctx.textAlign = 'left';
  }

  const afterRows = 550 + rowHeight * rows.length - 30;
  dashedLine(ctx, left, right, afterRows + 18);

  // Total dibayar
  const totalY = afterRows + 112;
  ctx.fillStyle = '#0f1740';
  ctx.font = '38px InterBold';
  ctx.fillText('Total Dibayar', left, totalY);
  ctx.textAlign = 'right';
  const amount = rupiah(order.sell_amount);
  fitFont(ctx, amount, 400, 66, 'InterExtra');
  ctx.fillText(amount, right, totalY + 4);
  ctx.textAlign = 'left';

  solidLine(ctx, left, right, totalY + 62, '#e4e7f0', 2);

  // Footer
  ctx.textAlign = 'center';
  ctx.fillStyle = '#2b3355';
  const footerText = settings.receiptFooter || 'Terima kasih sudah berbelanja!';
  fitFont(ctx, footerText, 720, 30, 'Inter');
  ctx.fillText(footerText, W / 2, totalY + 122);

  const username = String(settings.botUsername || config.botUsername || '').replace(/^@/, '');
  const join1 = String(settings.join1Url || '').replace(/^https?:\/\/t\.me\//i, '').replace(/^@/, '');
  const join2 = String(settings.join2Url || '').replace(/^https?:\/\/t\.me\//i, '').replace(/^@/, '');
  let footerY = totalY + 168;
  if (username) {
    ctx.fillStyle = '#2b3355';
    ctx.font = '29px Inter';
    ctx.fillText(`Bot: @${username}`, W / 2, footerY);
    footerY += 44;
  }
  if (join1) {
    ctx.fillStyle = '#2b3355';
    ctx.font = '29px Inter';
    ctx.fillText(`Channel: @${join1}`, W / 2, footerY);
    footerY += 44;
  }
  if (join2) {
    ctx.fillStyle = '#2b3355';
    ctx.font = '29px Inter';
    ctx.fillText(`Grup: @${join2}`, W / 2, footerY);
  }
  ctx.textAlign = 'left';

  return canvasEl.toBuffer('image/png');
}

/** Struk teks blockquote (dipakai bila render gambar mati / nonaktif). */
export function receiptText(order, { forAdmin = false } = {}) {
  const lines = [
    `🧾 <b>Struk #${order.id}</b>`,
    '<blockquote>',
    `Layanan: ${escapeHtml(order.service_name || '-')}`,
    `Tujuan: ${escapeHtml(order.destination || '-')}`,
    `Qty: ${order.qty || 1}`,
    `Harga Jual: ${rupiah(order.sell_amount)}`,
    `Metode: ${escapeHtml(paymentMethodLabel(order.payment_method))}`,
    `Status: ${statusLabel(order.status)}`,
    `Waktu: ${formatDate(order.completed_at || order.paid_at || order.created_at, { withZone: true })}`,
    '</blockquote>',
  ];
  if (forAdmin) {
    lines.push(
      '<blockquote>',
      `Modal: ${rupiah(order.cost_amount)}`,
      `Laba: ${rupiah(order.profit)}`,
      `Provider Ref: <code>${escapeHtml(order.provider_ref || '-')}</code>`,
      `Provider cadangan: ${order.fallback_used ? 'dipakai (failover)' : 'tidak'}`,
      '</blockquote>',
    );
  }
  return truncate(lines.join('\n'), 3900);
}

/** Alias detail order untuk panel admin (struk + modal/laba). */
export function orderDetailText(order, opts = {}) {
  return receiptText(order, opts);
}

/** Ringkasan order untuk pesan konfirmasi/checkout. */
export function orderSummaryText(order, { forAdmin = false } = {}) {
  const lines = [
    `🧾 <b>Ringkasan #${order.id}</b>`,
    '<blockquote>',
    `Layanan: ${escapeHtml(order.service_name || '-')}`,
    `Tujuan: ${escapeHtml(order.destination || '-')}`,
    `Qty: ${order.qty || 1}`,
    `Harga Jual: ${rupiah(order.sell_amount)}${order.discount_amount ? ` (diskon ${rupiah(order.discount_amount)})` : ''}`,
  ];
  if (forAdmin) {
    lines.push(`Modal: ${rupiah(order.cost_amount)} · Laba: ${rupiah(order.sell_amount - order.cost_amount)}`);
  }
  lines.push(`Status: ${statusLabel(order.status)}`, `Kode: <code>${escapeHtml(order.code || '-')}</code>`, '</blockquote>');
  return lines.join('\n');
}

export function receiptDeepLink(serviceId) {
  const username = String(storeSettings().botUsername || config.botUsername || '').replace(/^@/, '');
  if (!username) return null;
  return `https://t.me/${username}?start=buy_${serviceId}`;
}

/** Terima hanya URL http(s) yang sah; nilai lain (mis. ID channel) diabaikan. */
function safeUrl(value) {
  const text = String(value ?? '').trim();
  return /^https?:\/\/[^\s]+$/i.test(text) ? text : '';
}

/** Tombol URL di bawah struk (aman saat struk diteruskan). */
export function receiptKeyboard(order, { archive = false } = {}) {
  if (!config.receiptButtonsEnabled) return undefined;
  const settings = storeSettings();
  const rows = [];
  // Tombol aksi langsung di struk user: beli ulang paket yang sama & unduh PDF.
  if (!archive && order.id) {
    rows.push([
      { text: '🔁 Beli Lagi', callback_data: `b:again:${order.id}` },
      { text: '🧾 Struk PDF', callback_data: `hist:pdf:${order.id}` },
    ]);
  }
  const urlButtons = [];
  const buyUrl = safeUrl(receiptDeepLink(order.service_id));
  if (buyUrl && !(archive && settings.archiveHideBuy)) urlButtons.push({ text: '🛒 Beli di Sini', url: buyUrl });
  const join1 = safeUrl(settings.join1Url || config.join1Url);
  if (join1) urlButtons.push({ text: '📢 Join Channel', url: join1 });
  const join2 = safeUrl(settings.join2Url || config.join2Url);
  if (join2) urlButtons.push({ text: '👥 Join Kedua', url: join2 });
  // Maksimal 2 tombol URL per baris.
  for (let i = 0; i < urlButtons.length; i += 2) rows.push(urlButtons.slice(i, i + 2));
  return rows.length ? { inline_keyboard: rows } : undefined;
}

function buildImagePdf(jpeg, width, height) {
  const pageW = 595;
  const pageH = 842;
  const margin = 24;
  const scale = Math.min((pageW - margin * 2) / width, (pageH - margin * 2) / height);
  const dw = width * scale;
  const dh = height * scale;
  const x = (pageW - dw) / 2;
  const y = (pageH - dh) / 2;
  const content = `q\n${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm\n/Im0 Do\nQ\n`;
  const objs = [];
  objs[1] = Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objs[2] = Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  objs[3] = Buffer.from(`3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`);
  objs[4] = Buffer.concat([
    Buffer.from(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`),
    jpeg,
    Buffer.from('\nendstream\nendobj\n'),
  ]);
  objs[5] = Buffer.from(`5 0 obj\n<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream\nendobj\n`);
  const chunks = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')];
  const offsets = [0];
  let pos = chunks[0].length;
  for (let i = 1; i <= 5; i += 1) {
    offsets[i] = pos;
    chunks.push(objs[i]);
    pos += objs[i].length;
  }
  let xref = 'xref\n0 6\n0000000000 65535 f \n';
  for (let i = 1; i <= 5; i += 1) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pos}\n%%EOF\n`;
  chunks.push(Buffer.from(xref));
  return Buffer.concat(chunks);
}

/** Struk PDF (gambar struk JPEG di dalam halaman A4). */
export async function receiptPdf(order) {
  const canvas = loadCanvas();
  if (!canvas) return null;
  try {
    const settings = storeSettings();
    const logoBuffer = await resolveLogoBuffer(settings);
    const png = renderReceiptImage({ order, settings, logoBuffer });
    if (!png) return null;
    const img = new canvas.Image();
    img.src = png;
    const width = img.width || 1080;
    const height = img.height || 1350;
    const sheet = canvas.createCanvas(width, height);
    const cx = sheet.getContext('2d');
    cx.fillStyle = '#ffffff';
    cx.fillRect(0, 0, width, height);
    cx.drawImage(img, 0, 0, width, height);
    return buildImagePdf(sheet.toBuffer('image/jpeg', 85), width, height);
  } catch (err) {
    console.warn('[receipt] gagal buat PDF:', err.message);
    return null;
  }
}

async function resolveLogoBuffer(settings) {
  if (!settings.receiptLogo) return null;
  try {
    const { getBot } = await import('./notify.js');
    const bot = getBot();
    let url = settings.receiptLogo;
    if (!/^https?:\/\//i.test(url) && bot) {
      const link = await bot.telegram.getFileLink(url);
      url = link.href;
    }
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    return Buffer.from(await res.arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * Kirim struk ke user (gambar bila RECEIPT_IMAGE_ENABLED, fallback teks) dan
 * arsipkan salinan ke BACKUP_CHANNEL_ID. Menyimpan receiptFileId di orders.
 */
export async function sendReceipt(order, { caption = null } = {}) {
  const { getBot, notifyUser } = await import('./notify.js');
  const bot = getBot();
  if (!bot) return { sent: false };
  const settings = storeSettings();
  const userRow = getDb().prepare('SELECT telegram_id FROM users WHERE id = ?').get(Number(order.user_id));
  const telegramId = userRow?.telegram_id;
  const kb = receiptKeyboard(order);
  const text = receiptText(order);

  let imageBuffer = null;
  if (config.receiptImageEnabled) {
    try {
      const logoBuffer = await resolveLogoBuffer(settings);
      imageBuffer = renderReceiptImage({ order, settings, logoBuffer });
    } catch (err) {
      console.warn('[receipt] render gambar gagal, fallback teks:', err.message);
    }
  }

  if (imageBuffer) {
    try {
      const photoCaption = caption || `🧾 <b>Struk #${order.id}</b> · ${statusLabel(order.status)}`;
      const sent = await sendPhotoBuffer(Number(telegramId), imageBuffer, {
        filename: `struk-${order.id}.png`,
        contentType: 'image/png',
        caption: truncate(photoCaption, 1000),
        parse_mode: 'HTML',
        reply_markup: kb,
      });
      const fileId = sent?.photo?.[sent.photo.length - 1]?.file_id || null;
      if (fileId) updateOrder(order.id, { receipt_file_id: fileId });
      getDb()
        .prepare('INSERT INTO receipts (order_id, template_name, image_file_id) VALUES (?, ?, ?)')
        .run(order.code, 'canva', fileId);
    } catch (err) {
      // Semua percobaan gambar gagal: kirim struk teks agar user tetap menerima rincian.
      console.warn('[receipt] kirim foto gagal, fallback teks:', err.message);
      imageBuffer = null;
    }
  }

  if (!imageBuffer) {
    await notifyUser(telegramId, text, kb ? { reply_markup: kb } : {});
  }

  // Arsip ke channel backup (satu salinan).
  if (config.backupChannelId) {
    try {
      if (imageBuffer) {
        await sendPhotoBuffer(config.backupChannelId, imageBuffer, {
          filename: `arsip-struk-${order.code}.png`,
          contentType: 'image/png',
          caption: `🗂️ Arsip struk #${order.id} · ${escapeHtml(order.service_name || '')} · ${rupiah(order.sell_amount)}`,
          parse_mode: 'HTML',
          reply_markup: receiptKeyboard(order, { archive: true }),
        });
      } else {
        await bot.telegram.sendMessage(config.backupChannelId, `🗂️ Arsip struk\n${text}`, {
          parse_mode: 'HTML',
          reply_markup: receiptKeyboard(order, { archive: true }),
        });
      }
    } catch (err) {
      const desc = err?.description || err?.message || '';
      const hint = /chat not found/i.test(desc)
        ? ' Periksa BACKUP_CHANNEL_ID dan pastikan bot sudah menjadi anggota/admin channel.'
        : '';
      console.warn(`[receipt] gagal arsip struk ke channel ${config.backupChannelId}: ${desc}.${hint}`);
    }
  }

  return { sent: true, image: Boolean(imageBuffer), fileId: order.receipt_file_id || null };
}

export async function handleReceiptPhoto(ctx, session) {
  // Dipakai handler foto untuk bukti transfer topup.
  if (!session?.awaitingProofTopupId) return false;
  const fileId = ctx.message?.photo?.[ctx.message.photo.length - 1]?.file_id;
  if (!fileId) return false;
  const topup = attachTopupProof(session.awaitingProofTopupId, fileId);
  session.awaitingProofTopupId = null;
  await ctx.reply(`✅ Bukti transfer untuk topup #${topup.id} diterima. Admin akan memeriksa dan mengonfirmasi saldo Anda.`);
  return true;
}
