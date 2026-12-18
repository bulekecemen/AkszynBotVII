import { logAdmin } from '../../db/adminLog.js';
import { isOwnerCtx } from '../../middlewares/adminGuard.js';
import { button, keyboard } from '../../keyboards/mainMenu.js';
import { answerCb, respondText } from '../../ui/respond.js';
import { escapeHtml, truncate } from '../../ui/format.js';
import {
  ENV_SCHEMA,
  ENV_SECTIONS,
  sectionSlug,
  findDef,
  displayValue,
  shortDisplayValue,
  isOverridden,
  envOverrideCount,
  envDefaultText,
  entriesForSection,
  setEnvValue,
  resetEnvValue,
  resetAllEnvValues,
} from '../../services/envSettings.js';

const PAGE_SIZE = 8;

function sectionBySlug(slug) {
  return ENV_SECTIONS.find((s) => sectionSlug(s) === slug) || null;
}

function rootText() {
  const total = ENV_SCHEMA.length;
  const changed = envOverrideCount();
  return [
    '⚙️ <b>Pengaturan .env</b>',
    `<blockquote>Semua pengaturan dari file .env bisa diubah di sini. Nilai disimpan di database dan menimpa .env saat bot berjalan.\nTotal pengaturan: ${total}\nDiubah dari panel: ${changed}${changed ? ' (tandai ✏️)' : ''}</blockquote>`,
    'Pilih kelompok pengaturan di bawah. Tombol ✏️ berarti nilai sudah diubah dari panel. Tombol ♻️ mengembalikan nilai ke .env.',
  ].join('\n');
}

function rootKeyboard(owner) {
  const rows = [];
  const sections = ENV_SECTIONS.map((section) => {
    const defs = entriesForSection(section);
    const changed = defs.filter((d) => isOverridden(d.env)).length;
    const secretCount = defs.filter((d) => d.secret).length;
    return { section, defs, changed, secretCount };
  });
  for (let i = 0; i < sections.length; i += 2) {
    const row = sections.slice(i, i + 2).map((item) => {
      const mark = item.changed ? ` ✏️${item.changed}` : '';
      const lock = item.secretCount && !owner ? ' 🔒' : '';
      return button(truncate(`${item.section} (${item.defs.length})${mark}${lock}`, 40), `adm:env:sec:${sectionSlug(item.section)}:1`);
    });
    rows.push(row);
  }
  if (owner) rows.push([button('♻️ Reset Semua ke .env', 'adm:env:resetall')]);
  rows.push([button('🔌 Koneksi API', 'adm:conn'), button('⚙️ Panel Admin', 'adm:home')]);
  return keyboard(rows);
}

function sectionText(section) {
  const defs = entriesForSection(section);
  const changed = defs.filter((d) => isOverridden(d.env)).length;
  return [
    `⚙️ <b>Pengaturan .env — ${escapeHtml(section)}</b>`,
    `<blockquote>${defs.length} pengaturan · ${changed} diubah dari panel</blockquote>`,
    'Tekan nama pengaturan untuk melihat nilai dan mengubahnya.',
  ].join('\n');
}

function sectionKeyboard(ctx, section, page = 1) {
  const owner = isOwnerCtx(ctx);
  const defs = entriesForSection(section);
  const pages = Math.max(1, Math.ceil(defs.length / PAGE_SIZE));
  const current = Math.min(Math.max(1, Number(page) || 1), pages);
  const slice = defs.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const rows = slice.map((def) => {
    const mark = isOverridden(def.env) ? '✏️' : '⚙️';
    const lock = def.secret && !owner ? ' 🔒' : '';
    const text = truncate(`${mark} ${def.env} = ${shortDisplayValue(def, 24)}${lock}`, 60);
    return [button(text, `adm:env:key:${def.env}`)];
  });
  const nav = [];
  if (current > 1) nav.push(button('⬅️', `adm:env:sec:${sectionSlug(section)}:${current - 1}`));
  if (current < pages) nav.push(button('➡️', `adm:env:sec:${sectionSlug(section)}:${current + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([button('◀️ Semua Kelompok', 'adm:env'), button('🏠 Panel Admin', 'adm:home')]);
  return { text: truncate(sectionText(section), 3800), keyboard: keyboard(rows) };
}

function typeNote(def) {
  if (def.type === 'bool') return 'true / false';
  if (def.type === 'enum') return (def.options || []).map((o) => o || 'auto').join(' / ');
  if (def.type === 'list') return 'angka dipisah koma';
  if (def.type === 'url') return 'http(s)://...';
  if (def.type === 'int') return 'angka bulat';
  if (def.type === 'number') return 'angka';
  if (def.type === 'time') return 'HH:MM';
  if (def.type === 'cron') return '5 bagian cron';
  if (def.type === 'text') return 'teks bebas';
  return 'teks';
}

function keyText(def) {
  const changed = isOverridden(def.env);
  const value = displayValue(def);
  const fallback = def.secret ? '••••' : envDefaultText(def) || '(kosong)';
  const lines = [
    `⚙️ <b>${escapeHtml(def.env)}</b>`,
    `<blockquote>${escapeHtml(def.label)}\nNilai sekarang: <code>${escapeHtml(value)}</code>\nSumber: ${changed ? 'Panel admin (menimpa .env)' : 'File .env'}\nDefault .env: <code>${escapeHtml(truncate(String(fallback), 120))}</code>\nTipe: ${escapeHtml(typeNote(def))}${def.restart ? '\nPerlu restart bot agar berlaku penuh' : ''}${def.secret ? '\nRahasia (hanya OWNER yang bisa mengubah)' : ''}</blockquote>`,
  ];
  return lines.join('\n');
}

function keyKeyboard(def) {
  const rows = [];
  if (def.type === 'bool') {
    rows.push([button('✅ true / aktif', `adm:env:set:${def.env}:true`), button('❌ false / nonaktif', `adm:env:set:${def.env}:false`)]);
  } else if (def.type === 'enum') {
    const opts = (def.options || []).map((opt) => button(opt === '' ? 'auto' : opt, `adm:env:set:${def.env}:${opt === '' ? '__empty__' : opt}`));
    for (let i = 0; i < opts.length; i += 2) rows.push(opts.slice(i, i + 2));
  } else {
    rows.push([button('✏️ Ubah Nilai', `adm:env:edit:${def.env}`)]);
  }
  if (isOverridden(def.env)) rows.push([button('♻️ Kembalikan ke .env', `adm:env:reset:${def.env}`)]);
  rows.push([button('◀️ Kelompok', `adm:env:sec:${sectionSlug(def.section)}:1`), button('⚙️ Semua', 'adm:env')]);
  return keyboard(rows);
}

async function showRoot(ctx) {
  return respondText(ctx, { text: rootText(), keyboard: rootKeyboard(isOwnerCtx(ctx)) });
}

async function showKey(ctx, def) {
  return respondText(ctx, { text: keyText(def), keyboard: keyKeyboard(def) });
}

function canEdit(ctx, def) {
  if (def.secret && !isOwnerCtx(ctx)) {
    return '⛔ Hanya OWNER toko yang bisa mengubah nilai rahasia ini.';
  }
  return null;
}

export async function handleEnvAdmin(ctx, session, args) {
  const action = args[0];
  const owner = isOwnerCtx(ctx);

  if (!action) {
    await answerCb(ctx);
    return showRoot(ctx);
  }
  if (action === 'sec') {
    await answerCb(ctx);
    const section = sectionBySlug(args[1]);
    if (!section) return showRoot(ctx);
    const view = sectionKeyboard(ctx, section, Number(args[2]) || 1);
    return respondText(ctx, view);
  }
  if (action === 'key') {
    await answerCb(ctx);
    const def = findDef(args[1]);
    if (!def) return showRoot(ctx);
    return showKey(ctx, def);
  }
  if (action === 'edit') {
    const def = findDef(args[1]);
    if (!def) return answerCb(ctx, 'Pengaturan tidak dikenal.', true);
    const deny = canEdit(ctx, def);
    if (deny) return answerCb(ctx, deny, true);
    await answerCb(ctx);
    session.admin = { action: `env:${def.env}` };
    return respondText(ctx, {
      text: `✏️ <b>Ubah ${escapeHtml(def.env)}</b>\n<blockquote>${escapeHtml(def.label)}\nNilai sekarang: <code>${escapeHtml(displayValue(def))}</code>\nTipe: ${escapeHtml(typeNote(def))}</blockquote>Kirim nilai baru. Ketuk Batal untuk kembali.`,
      keyboard: keyboard([[button('❌ Batal', `adm:env:key:${def.env}`)]]),
    });
  }
  if (action === 'set') {
    const def = findDef(args[1]);
    if (!def) return answerCb(ctx, 'Pengaturan tidak dikenal.', true);
    const deny = canEdit(ctx, def);
    if (deny) return answerCb(ctx, deny, true);
    const raw = args[2] === '__empty__' ? '' : String(args[2] ?? '');
    const result = setEnvValue(def.env, raw);
    if (!result.ok) return answerCb(ctx, result.reason, true);
    logAdmin(ctx.from.id, 'env_change', 'settings', def.env, def.secret ? '(disembunyikan)' : result.def.type === 'list' ? '(daftar ID)' : raw.slice(0, 80));
    await answerCb(ctx, '✅ Tersimpan.');
    return showKey(ctx, def);
  }
  if (action === 'reset') {
    const def = findDef(args[1]);
    if (!def) return answerCb(ctx, 'Pengaturan tidak dikenal.', true);
    const deny = canEdit(ctx, def);
    if (deny) return answerCb(ctx, deny, true);
    resetEnvValue(def.env);
    logAdmin(ctx.from.id, 'env_reset', 'settings', def.env);
    await answerCb(ctx, '♻️ Dikembalikan ke .env.');
    return showKey(ctx, def);
  }
  if (action === 'resetall') {
    if (!owner) return answerCb(ctx, 'Hanya OWNER yang bisa mengembalikan semua pengaturan ke .env.', true);
    await answerCb(ctx);
    return respondText(ctx, {
      text: '♻️ <b>Reset Semua Pengaturan .env</b>\n<blockquote>Semua nilai yang diubah dari panel akan dihapus dan kembali mengikuti file .env.</blockquote>Yakin?',
      keyboard: keyboard([[button('✅ Ya, Reset Semua', 'adm:env:resetall_yes'), button('❌ Batal', 'adm:env')]]),
    });
  }
  if (action === 'resetall_yes') {
    if (!owner) return answerCb(ctx, 'Hanya OWNER yang bisa mengembalikan semua pengaturan ke .env.', true);
    resetAllEnvValues();
    logAdmin(ctx.from.id, 'env_reset_all', 'settings', 'env');
    await answerCb(ctx, '♻️ Semua dikembalikan ke .env.');
    return showRoot(ctx);
  }
  return answerCb(ctx);
}

export async function handleEnvAdminText(ctx, session, admin, text) {
  if (!admin?.action?.startsWith('env:')) return false;
  const envName = admin.action.slice(4);
  const def = findDef(envName);
  session.admin = null;
  if (!def) return respondText(ctx, { text: 'Pengaturan tidak dikenal.', keyboard: keyboard([[button('◀️ Pengaturan .env', 'adm:env')]]) });
  const result = setEnvValue(def.env, text);
  if (!result.ok) {
    return respondText(ctx, {
      text: `❌ ${escapeHtml(result.reason)}\nKirim nilai lain untuk <code>${escapeHtml(def.env)}</code>.`,
      keyboard: keyboard([[button('✏️ Coba Lagi', `adm:env:edit:${def.env}`)], [button('◀️ Kembali', `adm:env:key:${def.env}`)]]),
    });
  }
  logAdmin(ctx.from.id, 'env_change', 'settings', def.env, def.secret ? '(disembunyikan)' : def.type === 'list' ? '(daftar ID)' : String(text).slice(0, 80));
  const note = def.restart ? '\n<i>Restart bot agar berlaku penuh.</i>' : '';
  return respondText(ctx, {
    text: `✅ <b>${escapeHtml(def.env)} disimpan</b>\n<blockquote>${escapeHtml(def.label)}\nNilai baru: <code>${escapeHtml(displayValue(def))}</code></blockquote>${note}`,
    keyboard: keyboard([
      [button('✏️ Ubah Lagi', `adm:env:key:${def.env}`)],
      [button('◀️ Kelompok', `adm:env:sec:${sectionSlug(def.section)}:1`), button('⚙️ Semua', 'adm:env')],
    ]),
  });
}
