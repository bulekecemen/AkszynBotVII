import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import cron from 'node-cron';
import { openDatabase } from '../db/sqlite.js';
import { config } from '../config.js';
import { backupTo, integrityCheck } from '../db/index.js';
import { getJson, setJson } from '../db/settings.js';
import { countUsers } from '../db/users.js';
import { countOrders } from '../db/orders.js';
import { getBot } from './notify.js';
import { formatDate, rupiah } from '../ui/format.js';

function stamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

function checkBackupFile(file) {
  let db;
  try {
    db = openDatabase(file, { readonly: true });
    return integrityCheck(db);
  } catch (err) {
    console.error('[backup] file backup rusak:', err.message);
    return false;
  } finally {
    try {
      db?.close();
    } catch {
      /* sudah tertutup */
    }
  }
}

function encryptArchive(dbFile) {
  const password = config.backupEncryptPassword;
  if (!password) return dbFile;
  const zipFile = `${dbFile}.zip`;
  const res = spawnSync('zip', ['-j', '-q', '-P', password, zipFile, dbFile], { encoding: 'utf8' });
  if (res.status !== 0 || !fs.existsSync(zipFile)) {
    const seven = spawnSync('7z', ['a', '-tzip', `-p${password}`, '-y', zipFile, dbFile], { encoding: 'utf8' });
    if (seven.status !== 0 || !fs.existsSync(zipFile)) {
      throw new Error('Gagal membuat arsip terenkripsi (butuh zip atau 7z di server).');
    }
  }
  fs.rmSync(dbFile, { force: true });
  return zipFile;
}

/**
 * Backup SQLite: db.backup() -> cek integrity_check -> (opsional) zip berpassword ->
 * kirim ke BACKUP_CHANNEL_ID -> rotasi BACKUP_KEEP_LAST terbaru.
 * File .env dan secret tidak pernah ikut diarsipkan.
 */
export async function runBackup({ reason = 'cron' } = {}) {
  const bot = getBot();
  if (!config.backupChannelId) {
    return { ok: false, reason: 'BACKUP_CHANNEL_ID belum diisi.' };
  }
  if (!bot) return { ok: false, reason: 'Bot belum terhubung.' };

  const dir = path.resolve('data/backups');
  fs.mkdirSync(dir, { recursive: true });
  const dbFile = path.join(dir, `bot-${stamp()}.db`);

  await backupTo(dbFile);
  const ok = integrityCheck() && checkBackupFile(dbFile);
  if (!ok) {
    fs.rmSync(dbFile, { force: true });
    await bot.telegram
      .sendMessage(
        config.adminGroupId || config.adminIds[0],
        '⚠️ <b>Backup dibatalkan</b>\nPRAGMA integrity_check gagal. File backup TIDAK diunggah. Periksa database server.',
        { parse_mode: 'HTML' },
      )
      .catch(() => {});
    return { ok: false, reason: 'integrity_check gagal' };
  }

  let file = dbFile;
  let encrypted = false;
  if (config.backupEncryptPassword) {
    try {
      file = encryptArchive(dbFile);
      encrypted = true;
    } catch (err) {
      fs.rmSync(dbFile, { force: true });
      await bot.telegram
        .sendMessage(
          config.adminGroupId || config.adminIds[0],
          `⚠️ <b>Backup dibatalkan</b>\nArsip terenkripsi gagal dibuat: ${err.message}\nFile .db TIDAK diunggah tanpa enkripsi.`,
          { parse_mode: 'HTML' },
        )
        .catch(() => {});
      return { ok: false, reason: err.message };
    }
  }

  const caption = [
    '🗄️ <b>Backup database bot</b>',
    `<blockquote>Tanggal: ${formatDate(new Date().toISOString(), { withZone: true })}\nUser: ${countUsers()}\nOrder: ${countOrders()}\nJenis: ${encrypted ? 'ZIP terenkripsi' : 'SQLite .db'}\nAlasan: ${reason}</blockquote>`,
    '<i>File hanya berisi database. .env dan secret tidak ikut.</i>',
  ].join('\n');

  const sent = await bot.telegram.sendDocument(config.backupChannelId, { source: file }, { caption, parse_mode: 'HTML' });
  const history = getJson('backup_history', []);
  history.push({ messageId: sent.message_id, file: path.basename(file), at: new Date().toISOString(), encrypted });
  while (history.length > config.backupKeepLast) {
    const old = history.shift();
    if (old?.messageId) await bot.telegram.deleteMessage(config.backupChannelId, old.messageId).catch(() => {});
  }
  setJson('backup_history', history);
  fs.rmSync(file, { force: true });
  return { ok: true, encrypted, history: history.length };
}

let backupTask = null;

export function startBackupSchedule() {
  if (!config.backupEnabled || !config.backupCron) return null;
  if (backupTask) return backupTask;
  backupTask = cron.schedule(
    config.backupCron,
    () => {
      runBackup({ reason: 'cron' })
        .then((res) => console.log('[backup] selesai:', res.ok ? 'terkirim' : res.reason))
        .catch((err) => console.error('[backup] gagal:', err.message));
    },
    { timezone: config.timezone },
  );
  console.log(`[backup] jadwal aktif (${config.backupCron}, ${config.timezone}), simpan ${config.backupKeepLast} terakhir`);
  return backupTask;
}

export async function backupSummary() {
  const history = getJson('backup_history', []);
  const last = history[history.length - 1] || null;
  const dir = path.resolve('data/backups');
  let size = 0;
  try {
    for (const name of fs.readdirSync(dir)) size += fs.statSync(path.join(dir, name)).size;
  } catch {
    size = 0;
  }
  return { last, count: history.length, tempSize: size, lastText: last ? formatDate(last.at, { withZone: true }) : '-' };
}

export function backupInfoText() {
  return [
    `Channel arsip: ${config.backupChannelId ? 'terisi' : 'belum diisi'}`,
    `Jadwal: ${config.backupCron} (${config.timezone})`,
    `Simpan: ${config.backupKeepLast} backup terakhir`,
    `Enkripsi: ${config.backupEncryptPassword ? 'aktif (zip berpassword)' : 'nonaktif'}`,
  ].join('\n');
}

export { rupiah };
