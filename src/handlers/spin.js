import { config } from '../config.js';
import { spinCooldownLeft, spinDaily, lastSpin } from '../services/spin.js';
import { answerCb, respondText } from '../ui/respond.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { escapeHtml } from '../ui/format.js';

function cooldownText(ms) {
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.ceil((total % 3600) / 60);
  return h > 0 ? `${h} jam ${m} menit` : `${m} menit`;
}

export async function showSpin(ctx, user) {
  if (!config.spinEnabled) {
    return respondText(ctx, { text: 'Fitur spin harian sedang nonaktif.', keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
  }
  const wait = spinCooldownLeft(user.id);
  const last = lastSpin(user.id);
  const lines = [
    '🎁 <b>Spin Hadiah Harian</b>',
    '<blockquote>Satu kali sehari. Hadiahnya saldo bonus kecil atau poin member yang langsung masuk.</blockquote>',
  ];
  if (wait > 0) {
    lines.push(`⏳ Sudah spin. Bisa spin lagi dalam <b>${cooldownText(wait)}</b>.${last ? `\nHadiah terakhir: ${escapeHtml(last.prize_label || '-')}` : ''}`);
    return respondText(ctx, { text: lines.join('\n'), keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
  }
  return respondText(ctx, {
    text: lines.join('\n'),
    keyboard: keyboard([
      [button('🎁 Spin Sekarang', 'spin:go')],
      [button('💰 Isi Saldo', 'bal:menu'), button('🏠 Menu Utama', 'm:main')],
    ]),
  });
}

export async function handleSpinCallback(ctx, session, user, parts) {
  if (!config.spinEnabled) return answerCb(ctx, 'Fitur spin harian nonaktif.', true);
  if (parts[1] !== 'go') {
    await answerCb(ctx);
    return showSpin(ctx, user);
  }
  await answerCb(ctx, 'Mengundi hadiah...');
  const result = spinDaily(user.id);
  if (!result.ok) {
    return respondText(ctx, {
      text: `⏳ ${escapeHtml(result.reason)}`,
      keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  const line = result.type === 'balance'
    ? `Saldo Anda bertambah <b>${escapeHtml(result.detail)}</b>`
    : `Poin member bertambah <b>${escapeHtml(result.detail)}</b>`;
  return respondText(ctx, {
    text: [
      '🎉 <b>Selamat, Anda dapat hadiah!</b>',
      `<blockquote>${escapeHtml(result.label)}\n${escapeHtml(result.detail)}</blockquote>`,
      `${line}. Coba spin lagi besok ya!`,
    ].join('\n'),
    keyboard: keyboard([[button('💰 Cek Saldo', 'bal:menu')], [button('🏠 Menu Utama', 'm:main')]]),
  });
}
