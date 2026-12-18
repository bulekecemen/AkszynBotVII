/**
 * Local bot storage (JSON file) — NOT the provider balance.
 *
 * Provider balance (SekaliPay reseller) is read via GET /v1/balance.
 * The local balance here is each Telegram user's balance inside this bot:
 * credited after a confirmed QRIS top-up, debited only after a successful purchase.
 */

const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, '..', 'data', 'store.json');

function emptyDb() {
  return { users: {}, pendingTopups: {}, inputs: {}, creditedInvoices: {} };
}

function load() {
  try {
    if (!fs.existsSync(DATA_FILE)) return emptyDb();
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return Object.assign(emptyDb(), raw);
  } catch (_) {
    return emptyDb();
  }
}

let db = load();
let saveTimer = null;

function save() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
  }, 100);
}

const store = {
  getUser(chatId) {
    const id = String(chatId);
    if (!db.users[id]) {
      db.users[id] = { balance: 0, name: '', createdAt: new Date().toISOString() };
      save();
    }
    return db.users[id];
  },

  getBalance(chatId) {
    return this.getUser(chatId).balance;
  },

  credit(chatId, amount) {
    const u = this.getUser(chatId);
    u.balance += Number(amount);
    save();
    return u.balance;
  },

  /** Debit is only called after the API order reports paid. */
  debit(chatId, amount) {
    const u = this.getUser(chatId);
    if (u.balance < Number(amount)) return false;
    u.balance -= Number(amount);
    save();
    return true;
  },

  /* ---------- top-up invoices already credited (anti double credit) ---------- */
  isCredited(invoice) {
    return !!db.creditedInvoices[String(invoice)];
  },

  markCredited(invoice) {
    if (!invoice) return;
    db.creditedInvoices[String(invoice)] = true;
    save();
  },

  /* ---------- pending top-up (QRIS cash-in) ---------- */
  setPendingTopup(chatId, data) {
    db.pendingTopups[String(chatId)] = data;
    save();
  },
  getPendingTopup(chatId) {
    return db.pendingTopups[String(chatId)] || null;
  },
  clearPendingTopup(chatId) {
    delete db.pendingTopups[String(chatId)];
    save();
  },
  allPendingTopups() {
    return Object.entries(db.pendingTopups).map(([chatId, data]) => [Number(chatId), data]);
  },

  /* ---------- user text input state ---------- */
  setInput(chatId, data) {
    db.inputs[String(chatId)] = data;
    save();
  },
  getInput(chatId) {
    return db.inputs[String(chatId)] || null;
  },
  clearInput(chatId) {
    delete db.inputs[String(chatId)];
    save();
  },
};

module.exports = store;
