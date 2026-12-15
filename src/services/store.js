import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve('data');
const FILE = path.join(DIR, 'orders.json');

let orders = load();
let saveTimer = null;

function load() {
  try {
    const raw = fs.readFileSync(FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return new Map(Object.entries(parsed));
  } catch {
    return new Map();
  }
}

function persist() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      fs.mkdirSync(DIR, { recursive: true });
      fs.writeFileSync(FILE, JSON.stringify(Object.fromEntries(orders), null, 2));
    } catch (err) {
      console.error('[store] gagal menyimpan data pesanan:', err.message);
    }
  }, 500);
  saveTimer.unref?.();
}

export function saveOrder(refId, data) {
  if (!refId) return;
  orders.set(String(refId), { ...data, refId: String(refId), savedAt: new Date().toISOString() });
  persist();
}

export function getOrder(refId) {
  return orders.get(String(refId)) || null;
}

export function updateOrder(refId, patch) {
  const current = getOrder(refId);
  if (!current) return null;
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  orders.set(String(refId), next);
  persist();
  return next;
}

export function allOrders() {
  return [...orders.values()];
}

export function ordersWithStatus(status) {
  const want = String(status);
  return [...orders.values()].filter((order) => order.status === want);
}

const processedWebhooks = new Set();

export function isDuplicateWebhook(key) {
  if (processedWebhooks.has(key)) return true;
  processedWebhooks.add(key);
  if (processedWebhooks.size > 5000) {
    const first = processedWebhooks.values().next().value;
    processedWebhooks.delete(first);
  }
  return false;
}
