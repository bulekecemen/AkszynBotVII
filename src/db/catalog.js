import { getDb, nowIso } from './index.js';

/** Status yang berarti layanan tidak siap dijual. */
const UNAVAILABLE_STATUS_RE = /^(deposit_low|removed|off|inactive|disabled|sold[_ -]?out|habis|empty|out[_ -]?of[_ -]?stock|no[_ -]?stock|stok[_ -]?kosong|kosong|unavailable|not[_ -]?ready|maintenance)$/i;

export function isUnavailableStatus(status) {
  return UNAVAILABLE_STATUS_RE.test(String(status ?? '').trim());
}

/** Stok kosong bila jumlahnya diketahui dan 0 atau kurang. */
export function isStockEmpty(stock) {
  if (stock === null || stock === undefined || stock === '') return false;
  const n = Number(stock);
  return Number.isFinite(n) && n <= 0;
}

/** Layanan siap tampil dan dijual: aktif, status ready, dan stok tidak kosong. */
export function isServiceAvailableRow(row) {
  if (!row || Number(row.active) === 0) return false;
  if (isUnavailableStatus(row.stock_status)) return false;
  if (isStockEmpty(row.stock)) return false;
  return true;
}

function safeJson(text, fallback = {}) {
  if (!text) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/** Ubah baris tabel services menjadi objek mirip varian katalog lama. */
export function rowToVariant(row) {
  if (!row) return null;
  const meta = safeJson(row.meta, {});
  const categoryKey = row.category_key || meta.categoryKey || 'aplikasi';
  const categoryName = row.category_name || meta.apiCategory || '';
  const rawStockNumber = typeof row.stock === 'string' && row.stock.trim() === '' ? NaN : Number(row.stock);
  const stock = row.stock === null || row.stock === undefined || !Number.isFinite(rawStockNumber) ? null : rawStockNumber;
  const unavailableStatus = isUnavailableStatus(row.stock_status);
  const stockEmpty = isStockEmpty(row.stock);
  const listed =
    row.active !== 0 && !unavailableStatus && !stockEmpty
      ? meta.listed !== false || row.manual === 1
      : false;
  return {
    id: Number(row.id),
    sku: meta.sku || null,
    name: row.name || '',
    productName: row.product_name || meta.productName || '',
    price: Number(row.cost_amount) || 0,
    costAmount: Number(row.cost_amount) || 0,
    sellPrice: Number(row.sell_amount) || 0,
    markupMode: row.markup_mode,
    markupValue: Number(row.markup_value) || 0,
    comparePrice: meta.comparePrice || null,
    stock,
    status: meta.rawStatus ?? row.stock_status,
    rawStatus: meta.rawStatus ?? row.stock_status,
    rawStock: meta.rawStock ?? stock,
    listed,
    hiddenReason: listed ? null : (stockEmpty ? 'stok kosong' : meta.hiddenReason || row.stock_status || 'nonaktif'),
    orderProcess: meta.orderProcess || 'auto',
    isSmm: Boolean(meta.isSmm),
    h2hProvider: meta.h2hProvider || null,
    providerMeta: meta.providerMeta || { openDenom: false, minQty: row.min_qty, maxQty: row.max_qty, stepQty: null, qtyLabel: null },
    requiredFields: Array.isArray(meta.requiredFields) ? meta.requiredFields : [],
    validation: meta.validation || { available: false, requiresZoneId: false, fields: [] },
    description: meta.description || null,
    categoryKey,
    categoryName,
    apiCategory: categoryName,
    apiCategoryId: meta.apiCategoryId ?? null,
    productId: meta.productId ?? null,
    region: meta.region || null,
    gameType: meta.gameType || null,
    smmType: meta.smmType || null,
    digitalKind: meta.digitalKind || 'pulsa',
    digitalType: meta.digitalType || null,
    aplikasiGroup: meta.aplikasiGroup || 'lainnya',
    voucherGroup: meta.voucherGroup || 'lainnya',
    ewalletGroup: meta.ewalletGroup || 'lainnya',
    tagihanGroup: meta.tagihanGroup || 'lainnya',
    unit: row.unit || 'item',
    minQty: Number(row.min_qty) || 1,
    maxQty: Number(row.max_qty) || 100000,
    manual: row.manual === 1,
    providerCode: row.provider_code || null,
    fallbackProviderCode: row.fallback_provider_code || null,
    active: row.active !== 0,
    updatedAt: row.updated_at || null,
  };
}

export function ensureCategory({ key, name, icon = '', sortOrder = 0 }) {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM categories WHERE key = ?').get(key);
  if (existing) {
    db.prepare('UPDATE categories SET name = ?, icon = ?, sort_order = ? WHERE id = ?').run(name, icon, sortOrder, existing.id);
    return existing.id;
  }
  const info = db.prepare('INSERT INTO categories (key, name, icon, sort_order, active) VALUES (?, ?, ?, ?, 1)').run(key, name, icon, sortOrder);
  return Number(info.lastInsertRowid);
}

export function listCategories(activeOnly = true) {
  const sql = activeOnly
    ? 'SELECT * FROM categories WHERE active = 1 ORDER BY sort_order, id'
    : 'SELECT * FROM categories ORDER BY sort_order, id';
  return getDb().prepare(sql).all();
}

export function setCategoryActive(key, active) {
  getDb().prepare('UPDATE categories SET active = ? WHERE key = ?').run(active ? 1 : 0, key);
}

export function upsertProviderService(data) {
  const db = getDb();
  const existing = db.prepare('SELECT id FROM services WHERE id = ? AND manual = 0').get(data.id);
  const now = nowIso();
  const meta = JSON.stringify(data.meta || {});
  if (existing) {
    db.prepare(
      `UPDATE services SET category_id = ?, provider_code = ?, name = ?, product_name = ?, unit = ?,
        cost_amount = ?, markup_mode = ?, markup_value = ?, sell_amount = ?,
        min_qty = ?, max_qty = ?, stock_status = ?, stock = ?, active = ?, meta = ?, last_synced_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      data.categoryId ?? null, data.providerCode, data.name, data.productName || '', data.unit || 'item',
      data.costAmount || 0, data.markupMode || 'flat', data.markupValue || 0, data.sellAmount || 0,
      data.minQty || 1, data.maxQty || 100000, data.stockStatus || 'ready', data.stock ?? null, data.active === false ? 0 : 1,
      meta, now, now, data.id,
    );
    return 'updated';
  }
  if (existing === undefined) {
    // Manual service memakai id yang sama: jangan ditimpa sync provider.
    const manual = db.prepare('SELECT id FROM services WHERE id = ? AND manual = 1').get(data.id);
    if (manual) return 'skipped';
  }
  db.prepare(
    `INSERT INTO services (id, category_id, provider_code, name, product_name, unit, cost_amount, fallback_cost_amount,
      markup_mode, markup_value, sell_amount, min_qty, max_qty, stock_status, stock, active, manual, meta, last_synced_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
  ).run(
    data.id, data.categoryId ?? null, data.providerCode, data.name, data.productName || '', data.unit || 'item',
    data.costAmount || 0, data.fallbackCostAmount || 0, data.markupMode || 'flat', data.markupValue || 0, data.sellAmount || 0,
    data.minQty || 1, data.maxQty || 100000, data.stockStatus || 'ready', data.stock ?? null, data.active === false ? 0 : 1,
    meta, now, now,
  );
  return 'inserted';
}

/** Tandai layanan dari provider yang tidak muncul di sync terakhir sebagai nonaktif. */
export function deactivateMissing(syncedIds, syncedBefore) {
  const db = getDb();
  const rows = db.prepare('SELECT id FROM services WHERE manual = 0 AND (last_synced_at IS NULL OR last_synced_at < ?)').all(syncedBefore);
  for (const row of rows) {
    if (!syncedIds.has(Number(row.id))) {
      db.prepare("UPDATE services SET active = 0, stock_status = 'removed', updated_at = ? WHERE id = ?").run(nowIso(), row.id);
    }
  }
}

export function getServiceRow(id) {
  return getDb().prepare('SELECT * FROM services WHERE id = ?').get(Number(id)) || null;
}

export function getService(id) {
  return rowToVariant(getServiceRow(id));
}

export function updateService(id, patch) {
  const allowed = [
    'name', 'product_name', 'unit', 'cost_amount', 'markup_mode', 'markup_value', 'sell_amount',
    'min_qty', 'max_qty', 'stock_status', 'stock', 'active', 'detail_label', 'fallback_provider_code',
    'fallback_cost_amount', 'meta', 'provider_code',
  ];
  const cols = [];
  const values = [];
  for (const key of allowed) {
    if (patch[key] !== undefined) {
      cols.push(`${key} = ?`);
      values.push(typeof patch[key] === 'object' && patch[key] !== null ? JSON.stringify(patch[key]) : patch[key]);
    }
  }
  if (!cols.length) return getServiceRow(id);
  cols.push('updated_at = ?');
  values.push(nowIso(), Number(id));
  getDb().prepare(`UPDATE services SET ${cols.join(', ')} WHERE id = ?`).run(...values);
  return getServiceRow(id);
}

export function deleteService(id) {
  getDb().prepare('DELETE FROM services WHERE id = ?').run(Number(id));
}

export function listServices({ categoryKey = 'semua', search = '', includeHidden = false, limit = 500 } = {}) {
  const db = getDb();
  const where = [];
  const params = [];
  if (categoryKey && categoryKey !== 'semua') {
    where.push('c.key = ?');
    params.push(categoryKey);
  }
  if (!includeHidden) where.push('s.active = 1');
  if (search) {
    where.push('(lower(s.name) LIKE ? OR lower(s.product_name) LIKE ?)');
    const q = `%${search.toLowerCase()}%`;
    params.push(q, q);
  }
  const sql = `SELECT s.*, c.key AS category_key, c.name AS category_name
    FROM services s LEFT JOIN categories c ON c.id = s.category_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY s.sort_order, s.product_name, s.name, s.id LIMIT ?`;
  params.push(limit);
  return db.prepare(sql).all(...params).map(rowToVariant).filter((v) => includeHidden || v.listed !== false);
}

export function allServiceRows() {
  return getDb().prepare('SELECT s.*, c.key AS category_key, c.name AS category_name FROM services s LEFT JOIN categories c ON c.id = s.category_id').all();
}

export function serviceCounts() {
  const rows = getDb()
    .prepare(
      `SELECT s.*, c.key AS category_key, c.name AS category_name FROM services s LEFT JOIN categories c ON c.id = s.category_id
       WHERE s.active = 1`,
    )
    .all();
  const out = {};
  for (const row of rows) {
    const variant = rowToVariant(row);
    if (!variant.listed) continue;
    const key = variant.categoryKey || 'semua';
    out[key] = (out[key] || 0) + 1;
  }
  return out;
}

export function catalogInfo() {
  const row = getDb().prepare('SELECT COUNT(*) AS total, SUM(CASE WHEN active = 1 THEN 1 ELSE 0 END) AS active FROM services').get();
  return { total: row.total || 0, active: row.active || 0, inactive: (row.total || 0) - (row.active || 0) };
}
