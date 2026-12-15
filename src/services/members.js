import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve('data');
const FILE = path.join(DIR, 'users.json');

const members = load();
let saveTimer = null;

function load() {
  try {
    const raw = fs.readFileSync(FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return new Map(Object.entries(parsed && typeof parsed === 'object' ? parsed : {}));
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
      fs.writeFileSync(FILE, JSON.stringify(Object.fromEntries(members), null, 2));
    } catch (err) {
      console.error('[members] gagal menyimpan data member:', err.message);
    }
  }, 500);
  saveTimer.unref?.();
}

/** Catat member yang baru pertama kali terlihat. Tanggal bergabung tidak berubah. */
export function touchMember(from) {
  if (!from?.id) return null;
  const key = String(from.id);
  const now = new Date().toISOString();
  const prev = members.get(key);
  const entry = {
    firstSeen: prev?.firstSeen || now,
    lastSeen: now,
    username: from.username || prev?.username || '',
    firstName: from.first_name || prev?.firstName || '',
  };
  members.set(key, entry);
  persist();
  return entry;
}

export function memberOf(userId) {
  if (!userId && userId !== 0) return null;
  return members.get(String(userId)) || null;
}

export function memberCount() {
  return members.size;
}
