import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let canvasLib = null;
let fontsReady = false;

function loadCanvas() {
  if (canvasLib !== null) return canvasLib;
  try {
    canvasLib = require('@napi-rs/canvas');
  } catch (err) {
    console.warn('[captcha] @napi-rs/canvas tidak tersedia, pakai captcha teks:', err.message);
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
    console.warn('[captcha] gagal memuat font Inter:', err.message);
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

function rand(min, max) {
  return min + Math.random() * (max - min);
}

/** Render gambar captcha gaya Canva: latar biru-ungu, gelembung, kotak kaca, huruf acak berwarna. */
export function renderCaptchaImage(code) {
  const canvas = loadCanvas();
  if (!canvas) return null;
  registerFonts();
  const W = 760;
  const H = 320;
  const canvasEl = canvas.createCanvas(W, H);
  const ctx = canvasEl.getContext('2d');

  // Latar gradasi ungu-biru seperti contoh.
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#7d6cf5');
  bg.addColorStop(0.45, '#4f7df5');
  bg.addColorStop(1, '#2d8fe6');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Gelembung bulat transparan di sudut.
  const bubble = (cx, cy, r, alpha) => {
    ctx.fillStyle = `rgba(255,255,255,${alpha})`;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  };
  bubble(-40, 40, 150, 0.08);
  bubble(80, 330, 120, 0.07);
  bubble(790, 30, 70, 0.07);
  bubble(860, 330, 100, 0.06);

  // Garis elips tipis melingkar di latar.
  for (let i = 0; i < 7; i += 1) {
    ctx.save();
    ctx.translate(rand(180, 720), rand(140, 300));
    ctx.rotate(rand(-0.6, 0.6));
    ctx.strokeStyle = `rgba(255,255,255,${rand(0.18, 0.3).toFixed(2)})`;
    ctx.lineWidth = rand(1.5, 2.6);
    ctx.beginPath();
    ctx.ellipse(0, 0, rand(140, 340), rand(55, 130), 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Kotak kaca membulat.
  const padX = 46;
  const padY = 44;
  ctx.save();
  roundRect(ctx, padX, padY, W - padX * 2, H - padY * 2, 64);
  ctx.fillStyle = 'rgba(255,255,255,0.10)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.restore();

  // Huruf/angka acak: posisi, warna, ukuran, dan kemiringan berbeda.
  const chars = [...String(code || '')];
  const colors = ['#37c6f2', '#3fcdf5', '#ffd24a', '#ffa62b', '#ffd34d', '#56d3ff', '#ff8a3d'];
  const fontFamily = fontsReady === true || fontsReady ? 'InterExtra' : 'sans-serif';
  const innerX = padX + 52;
  const innerW = W - (padX + 52) * 2;
  const slot = innerW / Math.max(1, chars.length);
  chars.forEach((ch, i) => {
    const cx = innerX + slot * (i + 0.5) + rand(-8, 8);
    const cy = H / 2 + rand(-22, 22);
    const size = rand(118, 148);
    const angle = rand(-0.32, 0.32);
    const color = colors[Math.floor(Math.random() * colors.length)];
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    ctx.font = `800 ${size}px ${fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // Bayangan lembut di bawah huruf.
    ctx.fillStyle = 'rgba(30, 45, 130, 0.42)';
    ctx.fillText(ch, 6, 9);
    ctx.fillStyle = color;
    ctx.fillText(ch, 0, 0);
    ctx.restore();
  });

  // Beberapa garis lengkung tipis menimpa huruf agar tidak mudah dibaca bot.
  for (let i = 0; i < 3; i += 1) {
    ctx.save();
    ctx.strokeStyle = `rgba(255,255,255,${rand(0.22, 0.35).toFixed(2)})`;
    ctx.lineWidth = rand(1.5, 2.4);
    ctx.beginPath();
    const y0 = rand(100, 280);
    ctx.moveTo(padX + 20, y0);
    ctx.bezierCurveTo(rand(220, 420), rand(60, 320), rand(480, 680), rand(60, 320), W - padX - 20, rand(100, 280));
    ctx.stroke();
    ctx.restore();
  }

  // JPEG kualitas 85: ukuran file kecil (puluhan KB) agar upload tidak mudah putus di koneksi HP.
  return canvasEl.toBuffer('image/jpeg', 85);
}
