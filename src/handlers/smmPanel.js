import { config, isAdmin } from '../config.js';
import { SmmPanelError, createSmmPanelClient, normalizeIds } from '../services/smmPanelClient.js';
import { checkRate } from '../middlewares/rateLimit.js';
import { recordSmmPanelOrder, updateSmmPanelOrderStatus } from '../db/smmPanelOrders.js';
import { answerCb, respondText } from '../ui/respond.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { escapeHtml, truncate } from '../ui/format.js';

const ADMIN_ONLY_TEXT = '⛔ Perintah ini khusus admin toko.';
const DISABLED_TEXT =
  '📈 Jasa sosmed sedang nonaktif. Admin dapat mengaktifkannya di Panel Admin → Pengaturan .env → Jasa Sosmed.';
const MISSING_CREDENTIALS_TEXT =
  '⚠️ Kredensial Jasa sosmed belum lengkap. Isi SMM_PANEL_API_KEY dan SMM_PANEL_SECRET_KEY di Panel Admin → Pengaturan .env → Jasa Sosmed.';
const GENERIC_ERROR_TEXT = 'Terjadi kesalahan saat memproses permintaan Jasa sosmed.';

const FIELD_LABELS = {
  status: 'Status',
  refill: 'ID Refill',
  cancel: 'Cancel',
  order: 'ID Order',
  id: 'ID',
  charge: 'Charge',
  start_count: 'Start count',
  remains: 'Remaining',
  currency: 'Mata uang',
  msg: 'Pesan',
  message: 'Pesan',
};

function actorId(ctx) {
  return String(ctx.from?.id ?? ctx.chat?.id ?? '');
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function clearWizard(session) {
  if (!session) return;
  session.awaiting = null;
  session.smm = null;
}

function commandBody(text) {
  const raw = String(text ?? '');
  const match = raw.match(/^\/[^\s@]+(?:@[^\s@]+)?(?:\s+([\s\S]*))?$/);
  return match ? String(match[1] ?? '').trim() : raw.trim();
}

function firstArg(body) {
  return String(body ?? '').trim().split(/\s+/)[0] || '';
}

/** Teks aman dari nilai panel (tanpa membocorkan objek mentah). */
function textValue(value) {
  if (value === undefined || value === null || value === '') return '-';
  if (typeof value === 'object') return '-';
  return escapeHtml(truncate(String(value), 200));
}

function accessProblem(userId) {
  if (config.smmPanelAdminOnly && !isAdmin(userId)) return ADMIN_ONLY_TEXT;
  if (!config.smmPanelEnabled) return DISABLED_TEXT;
  if (!String(config.smmPanelApiKey || '').trim() || !String(config.smmPanelSecretKey || '').trim()) {
    return MISSING_CREDENTIALS_TEXT;
  }
  return null;
}

function buildClient() {
  return createSmmPanelClient({
    apiUrl: config.smmPanelApiUrl,
    apiKey: config.smmPanelApiKey,
    secretKey: config.smmPanelSecretKey,
    timeout: config.smmPanelTimeoutMs,
    actions: {
      refill: config.smmPanelActionRefill,
      refillMass: config.smmPanelActionRefillMass,
      cancel: config.smmPanelActionCancel,
      cancelMass: config.smmPanelActionCancelMass,
      refillStatus: config.smmPanelActionRefillStatus,
      refillStatusMass: config.smmPanelActionRefillStatusMass,
    },
    fields: {
      statusId: config.smmPanelFieldStatusId,
      orderId: config.smmPanelFieldOrderId,
      orderIds: config.smmPanelFieldOrderIds,
      refillId: config.smmPanelFieldRefillId,
      refillIds: config.smmPanelFieldRefillIds,
    },
  });
}

export function smmMenuText() {
  return [
    '🤖 <b>Menu Jasa sosmed</b>',
    '<blockquote>Perintah Jasa sosmed (Pusat Panel). Kunci API dan secret tidak pernah ditampilkan.</blockquote>',
    '<b>Cek</b>',
    '• /panelsaldo — profil dan saldo panel',
    '• /layanan [kategori] — daftar layanan panel',
    '• /status &lt;order_id&gt; — cek status order',
    '• /refillstatus &lt;refill_id&gt; — cek status refill',
    '• /refillstatusmassal &lt;id1,id2,...&gt; — status refill massal (maks 100 ID)',
    '',
    '<b>Order</b>',
    '• /smmorder &lt;service_id&gt; &lt;target&gt; &lt;quantity&gt; — order default',
    '• /orderkomentar &lt;service_id&gt; &lt;target&gt; &lt;username&gt; &lt;komentar&gt; — order custom comments',
    '',
    '<b>Refill dan cancel</b>',
    '• /refill &lt;order_id&gt; — request refill satu order',
    '• /refillmassal &lt;id1,id2,...&gt; — refill massal (maks 100 ID)',
    '• /smmcancel &lt;order_id&gt; — request cancel satu order',
    '• /cancelmassal &lt;id1,id2,...&gt; — cancel massal (maks 100 ID)',
    '',
    'Jika argumen order kurang, bot menjalankan wizard. Ketik /batal untuk membatalkan wizard.',
    '',
    '<i>Catatan: /menu, /saldo, /order, dan /cancel sudah dipakai bot toko. Perintah panel memakai nama di atas.</i>',
  ].join('\n');
}

export function formatProfile(profile) {
  const data = Array.isArray(profile) ? profile[0] : profile;
  if (!data || typeof data !== 'object') {
    return '❌ Profil Jasa sosmed tidak tersedia.';
  }
  const balance = data.balance ?? data.funds;
  const currency = data.currency ? ` ${textValue(data.currency)}` : '';
  return [
    '👤 <b>Profil Jasa sosmed</b>',
    '<blockquote>',
    `Username: ${textValue(data.username)}`,
    `Nama: ${textValue(data.full_name ?? data.name)}`,
    `Saldo: ${textValue(balance)}${currency}`,
    '</blockquote>',
  ].join('\n');
}

export function formatServices(services, category) {
  if (!Array.isArray(services)) {
    return '❌ Respons daftar layanan dari panel tidak valid.';
  }

  const keyword = String(category ?? '').trim().toLowerCase();
  const filtered = keyword
    ? services.filter((service) =>
        String(service?.category ?? '')
          .toLowerCase()
          .includes(keyword),
      )
    : services;

  if (filtered.length === 0) {
    return keyword
      ? `Tidak ada layanan untuk kategori "${escapeHtml(truncate(category, 60))}".`
      : 'Belum ada layanan yang tersedia.';
  }

  const lines = [`📈 <b>Daftar layanan Jasa sosmed (${filtered.length})</b>`];
  let length = lines[0].length;
  let shown = 0;
  for (const service of filtered.slice(0, 30)) {
    const s = service && typeof service === 'object' ? service : {};
    const categoryText = s.category ? ` | ${textValue(s.category)}` : '';
    const line = [
      `• ${textValue(s.id)} — ${textValue(s.name)}`,
      `  Harga: ${textValue(s.price)} | Min: ${textValue(s.min)} | Max: ${textValue(s.max)}${categoryText}`,
    ].join('\n');
    if (shown > 0 && length + line.length > 3300) break;
    lines.push(line);
    length += line.length + 1;
    shown += 1;
  }
  if (filtered.length > shown) {
    lines.push('', `Menampilkan ${shown} dari ${filtered.length} layanan. Gunakan kategori untuk mempersempit.`);
  }
  lines.push(
    '',
    '<b>Order default</b>',
    '/smmorder &lt;service_id&gt; &lt;target&gt; &lt;quantity&gt;',
    '',
    '<b>Order custom comments</b>',
    '/orderkomentar &lt;service_id&gt; &lt;target&gt; &lt;username&gt; &lt;komentar&gt;',
  );
  return lines.join('\n');
}

export function formatOrderStatus(data, orderId) {
  const item = Array.isArray(data) ? data[0] : data;
  if (!item || typeof item !== 'object') {
    return `ℹ️ Status order <code>${escapeHtml(truncate(String(orderId), 60))}</code> tidak tersedia.`;
  }
  const lines = [
    '📋 <b>Status Order Jasa sosmed</b>',
    '<blockquote>',
    `ID Order: <code>${escapeHtml(truncate(String(orderId), 60))}</code>`,
    `Status: ${textValue(item.status)}`,
  ];
  if (item.start_count !== undefined) lines.push(`Start count: ${textValue(item.start_count)}`);
  if (item.remains !== undefined) lines.push(`Remaining: ${textValue(item.remains)}`);
  if (item.charge !== undefined) {
    lines.push(`Charge: ${textValue(item.charge)}${item.currency ? ` ${textValue(item.currency)}` : ''}`);
  }
  if (item.msg) lines.push(`Pesan: ${textValue(item.msg)}`);
  lines.push('</blockquote>');
  return lines.join('\n');
}

function itemLine(item, idKey) {
  if (item === null || item === undefined) return '❌ -: data kosong';
  if (typeof item !== 'object' || Array.isArray(item)) return `• ${textValue(item)}`;

  const id = item[idKey] ?? item.order ?? item.refill ?? item.cancel ?? item.id ?? '-';
  const statusVal = item.status;
  const msg = item.msg ?? item.message ?? item.error;
  let ok;
  if (typeof statusVal === 'boolean') {
    ok = statusVal;
  } else if (typeof statusVal === 'string' && statusVal.trim()) {
    ok = !/fail|error|gagal|invalid|ditolak|rejected|denied/i.test(statusVal);
  } else {
    ok = !item.error;
  }

  const parts = [];
  if (statusVal !== undefined && statusVal !== null && statusVal !== '' && typeof statusVal !== 'boolean') {
    parts.push(textValue(statusVal));
  }
  if (item.refill !== undefined && item.refill !== null && String(item.refill) !== String(id)) {
    parts.push(`Refill: ${textValue(item.refill)}`);
  }
  if (item.cancel !== undefined && item.cancel !== null && String(item.cancel) !== String(id)) {
    parts.push(`Cancel: ${textValue(item.cancel)}`);
  }
  if (item.order !== undefined && item.order !== null && String(item.order) !== String(id)) {
    parts.push(`Order: ${textValue(item.order)}`);
  }
  if (msg !== undefined && msg !== null && msg !== '') parts.push(textValue(msg));
  if (!parts.length) parts.push(ok ? 'berhasil' : 'gagal');
  return `${ok ? '✅' : '❌'} ${textValue(id)}: ${parts.join(' | ')}`;
}

export function formatMassResult(data, idKey = 'order', label = 'aksi') {
  const heading = `📦 <b>Hasil ${escapeHtml(label)}</b>`;

  if (Array.isArray(data)) {
    if (!data.length) return `${heading}\n<blockquote>Tidak ada data hasil.</blockquote>`;
    const lines = [heading];
    let length = heading.length;
    let shown = 0;
    for (const item of data.slice(0, 100)) {
      const line = itemLine(item, idKey);
      if (shown > 0 && length + line.length > 3400) break;
      lines.push(line);
      length += line.length + 1;
      shown += 1;
    }
    if (shown < data.length) lines.push(`…dan ${data.length - shown} item lainnya.`);
    return lines.join('\n');
  }

  if (data && typeof data === 'object') {
    const singleKeys = ['status', 'msg', 'message', 'error', 'refill', 'cancel', 'order', 'id'];
    if (singleKeys.some((key) => hasOwn(data, key))) {
      return `${heading}\n${itemLine(data, idKey)}`;
    }
    const entries = Object.entries(data);
    if (!entries.length) return `${heading}\n<blockquote>Tidak ada data hasil.</blockquote>`;
    const lines = [heading];
    let length = heading.length;
    let shown = 0;
    for (const [key, value] of entries.slice(0, 100)) {
      const line =
        value && typeof value === 'object' && !Array.isArray(value)
          ? itemLine({ ...value, [idKey]: value[idKey] ?? key }, idKey)
          : `• ${textValue(key)}: ${textValue(value)}`;
      if (shown > 0 && length + line.length > 3400) break;
      lines.push(line);
      length += line.length + 1;
      shown += 1;
    }
    if (shown < entries.length) lines.push(`…dan ${entries.length - shown} item lainnya.`);
    return lines.join('\n');
  }

  if (data === null || data === undefined || data === '') {
    return `${heading}\n<blockquote>Permintaan terkirim.</blockquote>`;
  }
  return `${heading}\n<blockquote>${textValue(data)}</blockquote>`;
}

export function formatSingleDetail(data, { icon = '✅', title, idLabel = 'ID Order', fallbackId = '', idKey = 'order' }) {
  const head = `${icon} <b>${escapeHtml(title)}</b>`;
  if (Array.isArray(data)) return formatMassResult(data, idKey, title);
  if (data === null || data === undefined || data === '') {
    return `${head}\n<blockquote>${escapeHtml(idLabel)}: <code>${escapeHtml(truncate(String(fallbackId), 60))}</code></blockquote>`;
  }
  if (typeof data !== 'object') {
    return `${head}\n<blockquote>${escapeHtml(idLabel)}: <code>${escapeHtml(truncate(String(fallbackId), 60))}</code>\nHasil: ${textValue(data)}</blockquote>`;
  }
  if (data.status === false) {
    const msg = data.msg ?? data.message ?? 'Panel menolak permintaan.';
    return `❌ <b>${escapeHtml(title)} ditolak</b>\n<blockquote>${textValue(msg)}</blockquote>`;
  }

  const lines = [head, '<blockquote>', `${escapeHtml(idLabel)}: <code>${escapeHtml(truncate(String(fallbackId), 60))}</code>`];
  for (const key of ['status', 'refill', 'cancel', 'order', 'id', 'charge', 'start_count', 'remains', 'currency', 'msg', 'message']) {
    if (!hasOwn(data, key)) continue;
    const value = data[key];
    if (value === undefined || value === null || value === '' || typeof value === 'object') continue;
    if ((key === idKey || key === 'order' || key === 'id') && String(value) === String(fallbackId)) continue;
    const label = FIELD_LABELS[key] || key;
    const shown = key === 'status' && typeof value === 'boolean' ? (value ? 'berhasil' : 'gagal') : value;
    lines.push(`${label}: ${textValue(shown)}`);
  }
  lines.push('</blockquote>');
  return lines.join('\n');
}

function replyError(ctx, error) {
  if (error instanceof SmmPanelError) {
    console.warn(`[smm-panel] gagal (${error.code || 'error'})`);
    return respondText(ctx, {
      text: `❌ ${escapeHtml(truncate(String(error.message || 'Permintaan gagal.'), 300))}`,
    });
  }
  console.error('[smm-panel] error:', error?.code || error?.name || 'unknown');
  return respondText(ctx, { text: `❌ ${GENERIC_ERROR_TEXT}` });
}

function extractOrderId(result) {
  if (Array.isArray(result)) return extractOrderId(result[0]);
  if (result && typeof result === 'object') {
    for (const key of ['id', 'order', 'order_id']) {
      const value = result[key];
      if (value !== undefined && value !== null && String(value).trim() !== '') return String(value);
    }
    return '';
  }
  if (result === undefined || result === null) return '';
  return String(result).trim();
}

async function submitOrder(ctx, session, userId, payload) {
  if (!checkRate(`smm-order:${userId}`, { max: 3, windowMs: 60_000 })) {
    clearWizard(session);
    return respondText(ctx, {
      text: '⏳ Terlalu banyak percobaan order. Tunggu 1 menit lalu coba lagi lewat /smmorder.',
    });
  }

  try {
    const result = await buildClient().order(payload);
    clearWizard(session);
    const orderId = extractOrderId(result);
    const type = payload.komen !== undefined ? 'comments' : 'default';
    if (orderId) {
      try {
        recordSmmPanelOrder({
          telegramId: userId,
          panelOrderId: orderId,
          type,
          serviceId: payload.service,
          target: payload.data,
          username: payload.username || null,
          quantity: payload.quantity ?? null,
          comment: payload.komen ?? null,
          charge: result && typeof result === 'object' && !Array.isArray(result) ? result.charge : null,
        });
      } catch (err) {
        console.warn('[smm-panel] gagal menyimpan order lokal:', err?.code || err?.name || 'db');
      }
    }

    const lines = [
      '✅ <b>Order Jasa sosmed berhasil dibuat</b>',
      '<blockquote>',
      orderId ? `ID Order: <code>${escapeHtml(truncate(orderId, 60))}</code>` : 'ID Order: tidak dikembalikan panel',
      `Service ID: ${escapeHtml(truncate(String(payload.service), 40))}`,
      `Target: ${escapeHtml(truncate(String(payload.data), 200))}`,
    ];
    if (payload.quantity !== undefined) lines.push(`Jumlah: ${escapeHtml(String(payload.quantity))}`);
    if (payload.username) lines.push(`Username: ${escapeHtml(truncate(String(payload.username), 60))}`);
    lines.push('</blockquote>');
    if (orderId) {
      lines.push(`Cek progres dengan /status ${escapeHtml(truncate(orderId, 60))}.`);
    } else {
      lines.push('Periksa panel untuk memastikan order tercatat.');
    }
    return respondText(ctx, { text: lines.join('\n') });
  } catch (error) {
    clearWizard(session);
    return replyError(ctx, error);
  }
}

function startWizard(ctx, session, type) {
  session.awaiting = 'smm';
  session.smm = { type, step: 'service', data: {} };
  const total = type === 'comments' ? 4 : 3;
  const label = type === 'comments' ? 'Custom Comments' : 'Default';
  return respondText(ctx, {
    text: [
      `🧩 <b>Order Jasa sosmed — ${label}</b>`,
      `<blockquote>Langkah 1/${total}: kirim ID layanan (service_id). Lihat daftar dengan /layanan.\nKetik /batal untuk membatalkan.</blockquote>`,
    ].join('\n'),
  });
}

async function handleOrderCommand(ctx, session, userId, body, type) {
  if (type === 'comments') {
    const match = body.match(/^(\S+)\s+(\S+)\s+(\S+)(?:\s+([\s\S]+))?$/);
    const komen = match ? String(match[4] ?? '').trim() : '';
    if (!match || !komen) return startWizard(ctx, session, 'comments');
    const username = match[3] === '-' ? '' : match[3];
    return submitOrder(ctx, session, userId, {
      service: match[1],
      data: match[2],
      username,
      komen,
    });
  }

  const tokens = body.split(/\s+/).filter(Boolean);
  if (tokens.length < 3) return startWizard(ctx, session, 'default');
  const quantity = Number(tokens[2]);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return respondText(ctx, { text: '❌ Quantity harus berupa angka positif.' });
  }
  return submitOrder(ctx, session, userId, {
    service: tokens[0],
    data: tokens[1],
    quantity,
  });
}

export async function handleSmmCommand(ctx, session, action) {
  const userId = actorId(ctx);

  if (action === 'cancelwizard') {
    if (config.smmPanelAdminOnly && !isAdmin(userId)) {
      return respondText(ctx, { text: ADMIN_ONLY_TEXT });
    }
    clearWizard(session);
    return respondText(ctx, { text: '❌ Order dibatalkan. Tidak ada wizard aktif atau wizard sudah dibatalkan.' });
  }

  const problem = accessProblem(userId);
  if (problem) return respondText(ctx, { text: problem });
  clearWizard(session);

  if (action === 'menu') {
    return respondText(ctx, {
      text: smmMenuText(),
      keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]),
    });
  }

  if (!checkRate(`smm:${userId}`, { max: 8, windowMs: 10_000 })) {
    return respondText(ctx, { text: '⏳ Terlalu cepat. Tunggu beberapa detik lalu coba lagi.' });
  }

  const body = commandBody(ctx.message?.text);

  try {
    switch (action) {
      case 'profile': {
        const data = await buildClient().profile();
        return respondText(ctx, { text: formatProfile(data) });
      }
      case 'services': {
        const data = await buildClient().services();
        return respondText(ctx, { text: formatServices(data, body) });
      }
      case 'order':
        return handleOrderCommand(ctx, session, userId, body, 'default');
      case 'ordercomments':
        return handleOrderCommand(ctx, session, userId, body, 'comments');
      case 'status': {
        const orderId = firstArg(body);
        if (!orderId) return respondText(ctx, { text: 'Gunakan: /status &lt;order_id&gt;' });
        const data = await buildClient().status(orderId);
        const item = Array.isArray(data) ? data[0] : data;
        if (item && typeof item === 'object' && item.status !== undefined) {
          try {
            updateSmmPanelOrderStatus(orderId, String(item.status));
          } catch (err) {
            console.warn('[smm-panel] gagal memperbarui status lokal:', err?.code || err?.name || 'db');
          }
        }
        return respondText(ctx, { text: formatOrderStatus(data, orderId) });
      }
      case 'refill': {
        const orderId = firstArg(body);
        if (!orderId) return respondText(ctx, { text: 'Gunakan: /refill &lt;order_id&gt;' });
        const data = await buildClient().refill(orderId);
        return respondText(ctx, {
          text: formatSingleDetail(data, {
            title: 'Permintaan Refill Terkirim',
            idLabel: 'ID Order',
            fallbackId: orderId,
            idKey: 'order',
          }),
        });
      }
      case 'refillmass': {
        if (!body) return respondText(ctx, { text: 'Gunakan: /refillmassal &lt;id1,id2,...&gt;' });
        const ids = normalizeIds(body);
        const data = await buildClient().refillMass(ids);
        return respondText(ctx, { text: formatMassResult(data, 'order', 'Refill Massal') });
      }
      case 'cancel': {
        const orderId = firstArg(body);
        if (!orderId) return respondText(ctx, { text: 'Gunakan: /smmcancel &lt;order_id&gt;' });
        const data = await buildClient().cancel(orderId);
        return respondText(ctx, {
          text: formatSingleDetail(data, {
            title: 'Permintaan Cancel Terkirim',
            idLabel: 'ID Order',
            fallbackId: orderId,
            idKey: 'order',
          }),
        });
      }
      case 'cancelmass': {
        if (!body) return respondText(ctx, { text: 'Gunakan: /cancelmassal &lt;id1,id2,...&gt;' });
        const ids = normalizeIds(body);
        const data = await buildClient().cancelMass(ids);
        return respondText(ctx, { text: formatMassResult(data, 'order', 'Cancel Massal') });
      }
      case 'refillstatus': {
        const refillId = firstArg(body);
        if (!refillId) return respondText(ctx, { text: 'Gunakan: /refillstatus &lt;refill_id&gt;' });
        const data = await buildClient().refillStatus(refillId);
        return respondText(ctx, {
          text: formatSingleDetail(data, {
            icon: '📋',
            title: 'Status Refill',
            idLabel: 'ID Refill',
            fallbackId: refillId,
            idKey: 'refill',
          }),
        });
      }
      case 'refillstatusmass': {
        if (!body) return respondText(ctx, { text: 'Gunakan: /refillstatusmassal &lt;id1,id2,...&gt;' });
        const ids = normalizeIds(body);
        const data = await buildClient().refillStatusMass(ids);
        return respondText(ctx, { text: formatMassResult(data, 'refill', 'Status Refill Massal') });
      }
      default:
        return respondText(ctx, { text: 'Perintah panel tidak dikenal.' });
    }
  } catch (error) {
    return replyError(ctx, error);
  }
}

export async function handleSmmCallback(ctx, session, parts = []) {
  await answerCb(ctx);
  if (!parts[1] || parts[1] === 'menu') return handleSmmCommand(ctx, session, 'menu');
  return respondText(ctx, { text: 'Menu panel tidak dikenal.' });
}

export async function handleSmmText(ctx, session, user, text) {
  if (session?.awaiting !== 'smm' || !session.smm) return false;
  const problem = accessProblem(actorId(ctx));
  if (problem) {
    clearWizard(session);
    return respondText(ctx, { text: problem });
  }

  const wizard = session.smm;
  const data = wizard.data || (wizard.data = {});
  const total = wizard.type === 'comments' ? 4 : 3;
  const say = (textOut) => respondText(ctx, { text: textOut });
  const input = String(text ?? '').trim();

  if (wizard.step === 'service') {
    if (!input) return say('Kirim ID layanan (service_id), contoh: 123.');
    data.service = input;
    wizard.step = 'target';
    return say(`Langkah 2/${total}: kirim URL atau username target.`);
  }

  if (wizard.step === 'target') {
    if (!input) return say('Kirim URL atau username target.');
    data.data = input;
    if (wizard.type === 'comments') {
      wizard.step = 'username';
      return say('Langkah 3/4: kirim username pemilik komentar. Kirim <code>-</code> jika tidak ada.');
    }
    wizard.step = 'quantity';
    return say('Langkah 3/3: kirim jumlah order (angka positif).');
  }

  if (wizard.step === 'username') {
    if (!input) return say('Kirim username pemilik komentar. Kirim <code>-</code> jika tidak ada.');
    data.username = input === '-' ? '' : input;
    wizard.step = 'comments';
    return say('Langkah 4/4: kirim komentar. Boleh lebih dari satu baris.');
  }

  if (wizard.step === 'comments') {
    if (!input) return say('Komentar tidak boleh kosong. Kirim komentar untuk order ini.');
    data.komen = input;
    return submitOrder(ctx, session, actorId(ctx), data);
  }

  if (wizard.step === 'quantity') {
    const quantity = Number(input);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      return say('❌ Quantity harus berupa angka positif. Kirim jumlah order.');
    }
    data.quantity = quantity;
    return submitOrder(ctx, session, actorId(ctx), data);
  }

  clearWizard(session);
  return say('Sesi order tidak valid. Silakan mulai lagi dengan /smmorder.');
}
