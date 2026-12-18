// Encoder QR Code mandiri (mode byte, ECC level M), tanpa dependensi luar.
// Dipakai untuk menggambar ulang QRIS dari qr_string SekaliPay.
const RS_M = [
  [1, 10, 26], [1, 16, 44], [1, 26, 70], [2, 36, 100], [2, 48, 134],
  [4, 64, 172], [4, 72, 196], [4, 88, 242], [5, 110, 292], [5, 130, 346],
  [5, 150, 404], [8, 176, 466], [9, 198, 532], [9, 216, 581], [10, 240, 655],
  [10, 280, 733], [11, 308, 815], [13, 338, 901], [14, 364, 991], [16, 416, 1085],
  [17, 442, 1156], [17, 476, 1258], [18, 504, 1364], [20, 560, 1474], [21, 588, 1588],
  [23, 644, 1706], [25, 700, 1828], [26, 728, 1921], [28, 784, 2051], [29, 812, 2185],
  [31, 868, 2323], [33, 924, 2465], [35, 980, 2611], [37, 1036, 2761], [38, 1064, 2876],
  [40, 1120, 3034], [43, 1204, 3196], [45, 1260, 3362], [47, 1316, 3532], [49, 1372, 3706],
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecCount, gen) {
  const rem = new Array(ecCount).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.shift();
    rem.push(0);
    for (let i = 0; i < ecCount; i += 1) rem[i] ^= gfMul(gen[i + 1], factor);
  }
  return rem;
}

function pickVersion(byteLen) {
  for (let v = 1; v <= 40; v += 1) {
    const [, ecTotal, total] = RS_M[v - 1];
    const dataBits = (total - ecTotal) * 8;
    const countBits = v <= 9 ? 8 : 16;
    if (4 + countBits + byteLen * 8 <= dataBits) return v;
  }
  throw new Error('Data QR terlalu panjang');
}

function buildCodewords(bytes, version) {
  const [blocks, ecTotal, total] = RS_M[version - 1];
  const dataCwCount = total - ecTotal;
  const capacityBits = dataCwCount * 8;
  const countBits = version <= 9 ? 8 : 16;
  const bits = [];
  const pushBits = (value, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, countBits);
  for (const byte of bytes) pushBits(byte, 8);
  if (bits.length + 4 <= capacityBits) pushBits(0, 4);
  while (bits.length % 8 !== 0) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j += 1) value = (value << 1) | bits[i + j];
    data.push(value);
  }
  for (let pad = 0; data.length < dataCwCount; pad += 1) data.push(pad % 2 === 0 ? 0xec : 0x11);

  const ecCount = ecTotal / blocks;
  const shortLen = Math.floor(dataCwCount / blocks);
  const longBlocks = dataCwCount % blocks;
  const gen = rsGenerator(ecCount);
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let b = 0; b < blocks; b += 1) {
    const len = shortLen + (b >= blocks - longBlocks ? 1 : 0);
    const block = data.slice(offset, offset + len);
    offset += len;
    dataBlocks.push(block);
    ecBlocks.push(rsEncode(block, ecCount, gen));
  }
  const out = [];
  const maxDataLen = shortLen + (longBlocks > 0 ? 1 : 0);
  for (let i = 0; i < maxDataLen; i += 1) {
    for (const block of dataBlocks) if (i < block.length) out.push(block[i]);
  }
  for (let i = 0; i < ecCount; i += 1) {
    for (const block of ecBlocks) out.push(block[i]);
  }
  return out;
}

function alignmentPositions(version, size) {
  if (version === 1) return [];
  const numAlign = Math.floor(version / 7) + 2;
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (numAlign * 2 - 2)) * 2;
  const result = [6];
  for (let pos = size - 7; result.length < numAlign; pos -= step) result.splice(1, 0, pos);
  return result;
}

function maskBit(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function penalty(modules) {
  const n = modules.length;
  let score = 0;
  let dark = 0;
  for (let y = 0; y < n; y += 1) {
    let run = 1;
    for (let x = 1; x <= n; x += 1) {
      if (x < n && modules[y][x] === modules[y][x - 1]) {
        run += 1;
      } else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
  }
  for (let x = 0; x < n; x += 1) {
    let run = 1;
    for (let y = 1; y <= n; y += 1) {
      if (y < n && modules[y][x] === modules[y - 1][x]) {
        run += 1;
      } else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
  }
  for (let y = 0; y < n - 1; y += 1) {
    for (let x = 0; x < n - 1; x += 1) {
      const c = modules[y][x];
      if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) score += 3;
    }
  }
  const finder = [true, false, true, true, true, false, true];
  const matchesFinder = (get, i) => {
    for (let k = 0; k < 7; k += 1) if (get(i + k) !== finder[k]) return false;
    return true;
  };
  const fourLight = (get, start) => {
    for (let k = 0; k < 4; k += 1) if (get(start + k)) return false;
    return true;
  };
  const scan = (get) => {
    for (let i = 0; i + 7 <= n; i += 1) {
      if (!matchesFinder(get, i)) continue;
      if (i >= 4 && fourLight(get, i - 4)) score += 40;
      else if (i + 11 <= n && fourLight(get, i + 7)) score += 40;
    }
  };
  for (let y = 0; y < n; y += 1) scan((x) => modules[y][x]);
  for (let x = 0; x < n; x += 1) scan((y) => modules[y][x]);
  for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) if (modules[y][x]) dark += 1;
  const percent = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(percent - 50) / 5) * 10;
  return score;
}

/** Hasilkan matriks QR (array baris boolean) dari teks/byte. */
export function encodeQr(text) {
  const bytes = Array.from(new TextEncoder().encode(String(text)));
  const version = pickVersion(bytes.length);
  const size = 17 + version * 4;
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const isFunction = Array.from({ length: size }, () => new Array(size).fill(false));

  const setF = (x, y, dark) => {
    modules[y][x] = !!dark;
    isFunction[y][x] = true;
  };

  for (let i = 0; i < size; i += 1) {
    setF(6, i, i % 2 === 0);
    setF(i, 6, i % 2 === 0);
  }
  const drawFinder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || x >= size || y < 0 || y >= size) continue;
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        setF(x, y, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);
  const align = alignmentPositions(version, size);
  for (let i = 0; i < align.length; i += 1) {
    for (let j = 0; j < align.length; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0)) continue;
      const cx = align[i];
      const cy = align[j];
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          setF(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }
  const drawFormatBits = (mask) => {
    // ECC M = 00
    const data = (0b00 << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;
    const bit = (i) => ((bits >>> i) & 1) !== 0;
    for (let i = 0; i <= 5; i += 1) setF(8, i, bit(i));
    setF(8, 7, bit(6));
    setF(8, 8, bit(7));
    setF(7, 8, bit(8));
    for (let i = 9; i < 15; i += 1) setF(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i += 1) setF(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i += 1) setF(8, size - 15 + i, bit(i));
    setF(8, size - 8, true);
  };
  drawFormatBits(0);
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (version << 12) | rem;
    for (let i = 0; i < 18; i += 1) {
      const dark = ((bits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setF(a, b, dark);
      setF(b, a, dark);
    }
  }

  const codewords = buildCodewords(bytes, version);
  let bitIndex = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!isFunction[y][x] && bitIndex < codewords.length * 8) {
          modules[y][x] = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) !== 0;
          bitIndex += 1;
        }
      }
    }
  }

  let bestMask = 0;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    const trial = modules.map((row, y) => row.map((v, x) => (!isFunction[y][x] && maskBit(mask, x, y) ? !v : v)));
    // Format info ikut dihitung dalam penilaian.
    let rem = mask;
    for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = (((mask) << 10) | rem) ^ 0x5412;
    const setT = (x, y, dark) => {
      trial[y][x] = !!dark;
    };
    const bit = (i) => ((bits >>> i) & 1) !== 0;
    for (let i = 0; i <= 5; i += 1) setT(8, i, bit(i));
    setT(8, 7, bit(6));
    setT(8, 8, bit(7));
    setT(7, 8, bit(8));
    for (let i = 9; i < 15; i += 1) setT(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i += 1) setT(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i += 1) setT(8, size - 15 + i, bit(i));
    setT(8, size - 8, true);
    const score = penalty(trial);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
    }
  }
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!isFunction[y][x] && maskBit(bestMask, x, y)) modules[y][x] = !modules[y][x];
    }
  }
  drawFormatBits(bestMask);
  return { size, modules };
}
