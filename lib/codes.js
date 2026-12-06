// Membership card codes drawn as SVG, written from scratch (no libraries): a QR code (byte mode, error
// correction level M, versions 1–6, up to ~100 characters) and a Code 128 (set B) barcode. Phones scan the QR
// code with the kiosk camera; USB/Bluetooth barcode scanners at the desk read either.
const crypto = require('node:crypto');

// ---------- member codes ----------
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I, so a code can be read out loud
function newCode() {
  const b = crypto.randomBytes(8);
  return 'ZG' + Array.from(b, x => ALPHABET[x % 32]).join('');
}
// What a scanner typed: trimmed, upper case, and only the characters a code can hold.
const normalizeCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 40);

// ---------- QR code ----------
// Per version at level M: data codewords, EC codewords per block, blocks.
const QR_M = [null, [16, 10, 1], [28, 16, 1], [44, 26, 1], [64, 18, 2], [86, 24, 2], [108, 16, 4]];
const QR_ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34]];

function gfMul(a, b) {
  let r = 0;
  for (let i = 7; i >= 0; i--) {
    r = (r << 1) ^ ((r >> 7) * 0x11d);
    if ((b >> i) & 1) r ^= a;
  }
  return r & 0xff;
}

function rsGenerator(degree) {
  // Product of (x - 2^i) for i < degree, highest term dropped (it is always 1).
  let poly = new Array(degree).fill(0);
  poly[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      poly[j] = gfMul(poly[j], root);
      if (j + 1 < degree) poly[j] ^= poly[j + 1];
    }
    root = gfMul(root, 2);
  }
  return poly;
}

function rsRemainder(data, gen) {
  const rem = new Array(gen.length).fill(0);
  for (const byte of data) {
    const f = byte ^ rem.shift();
    rem.push(0);
    for (let i = 0; i < gen.length; i++) rem[i] ^= gfMul(gen[i], f);
  }
  return rem;
}

function qrMatrix(text) {
  const bytes = Buffer.from(String(text), 'utf8');
  let ver = 1;
  while (ver <= 6 && bytes.length + 2 > QR_M[ver][0]) ver++;
  if (ver > 6) throw new Error('Text too long for this QR code');
  const [dataLen, ecLen, blocks] = QR_M[ver];

  // Bits: mode 0100 (byte), 8-bit length, the bytes, terminator, then pad bytes.
  const bits = [];
  const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  put(4, 4); put(bytes.length, 8);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, dataLen * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < dataLen; pad ^= 0xec ^ 0x11) data.push(pad);

  // Split into equal blocks (true for versions 1–6 at level M), add error correction, interleave.
  const per = dataLen / blocks;
  const gen = rsGenerator(ecLen);
  const dBlocks = [], eBlocks = [];
  for (let b = 0; b < blocks; b++) {
    const d = data.slice(b * per, (b + 1) * per);
    dBlocks.push(d); eBlocks.push(rsRemainder(d, gen));
  }
  const final = [];
  for (let i = 0; i < per; i++) for (const d of dBlocks) final.push(d[i]);
  for (let i = 0; i < ecLen; i++) for (const e of eBlocks) final.push(e[i]);

  const size = 17 + 4 * ver;
  const m = Array.from({ length: size }, () => new Array(size).fill(false));
  const fn = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => { m[y][x] = dark; fn[y][x] = true; };

  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= size || y >= size) continue;
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      set(x, y, d !== 2 && d !== 4);
    }
  }
  const al = QR_ALIGN[ver];
  for (let i = 0; i < al.length; i++) for (let j = 0; j < al.length; j++) {
    const last = al.length - 1;
    if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(al[i] + dx, al[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  const drawFormat = (mask) => {
    const d = (0 << 3) | mask; // level M = 00
    let r = d;
    for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >> 9) * 0x537);
    const f = ((d << 10) | r) ^ 0x5412;
    const bit = (i) => ((f >> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  drawFormat(0);

  // Data in the zig-zag order, two columns at a time from the bottom right, skipping the timing column.
  let k = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
      const x = right - j;
      const y = ((right + 1) & 2) === 0 ? size - 1 - v : v;
      if (fn[y][x]) continue;
      if (k < final.length * 8) m[y][x] = ((final[k >> 3] >> (7 - (k & 7))) & 1) === 1;
      k++;
    }
  }

  const MASKS = [
    (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
    (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0,
  ];
  const applyMask = (mask) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fn[y][x] && MASKS[mask](x, y)) m[y][x] = !m[y][x];
  };
  let best = 0, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(mask); drawFormat(mask);
    const s = penalty(m, size);
    if (s < bestScore) { bestScore = s; best = mask; }
    applyMask(mask); // undo (XOR)
  }
  applyMask(best); drawFormat(best);
  return m;
}

// Lower is easier for cameras: long runs, 2x2 blocks, finder look-alikes and dark/light imbalance all cost.
function penalty(m, size) {
  let score = 0;
  const lines = [];
  for (let i = 0; i < size; i++) { lines.push(m[i]); lines.push(m.map(r => r[i])); }
  for (const line of lines) {
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && line[i] === line[i - 1]) run++;
      else { if (run >= 5) score += run - 2; run = 1; }
    }
    const s = line.map(b => (b ? '1' : '0')).join('');
    for (const pat of ['10111010000', '00001011101']) { let p = s.indexOf(pat); while (p >= 0) { score += 40; p = s.indexOf(pat, p + 1); } }
  }
  for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) {
    const c = m[y][x];
    if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) score += 3;
  }
  const dark = m.flat().filter(Boolean).length;
  score += Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
  return score;
}

function qrSvg(text, { px = 6, quiet = 4, label = 'QR code' } = {}) {
  const m = qrMatrix(text);
  const n = m.length + quiet * 2;
  let d = '';
  m.forEach((row, y) => row.forEach((dark, x) => { if (dark) d += `M${x + quiet} ${y + quiet}h1v1h-1z`; }));
  return `<svg class="qr" role="img" aria-label="${label}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${n * px}" height="${n * px}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

// ---------- Code 128, set B ----------
// Bar/space widths for values 0–106 (106 = stop, which has a final 2-wide bar).
const C128 = ('212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 ' +
  '123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 ' +
  '111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 ' +
  '231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 ' +
  '141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 ' +
  '124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 ' +
  '311141 411131 211412 211214 211232 2331112').split(' ');

function code128Values(text) {
  const vals = [104]; // start B
  for (const ch of String(text)) {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 126) throw new Error('Code 128 set B holds printable ASCII only');
    vals.push(c - 32);
  }
  const check = vals.reduce((sum, v, i) => sum + v * (i || 1), 0) % 103;
  vals.push(check, 106);
  return vals;
}

function code128Svg(text, { height = 60, module = 2, quiet = 10, label = 'Barcode' } = {}) {
  const widths = code128Values(text).map(v => C128[v]).join('');
  let x = quiet, d = '';
  [...widths].forEach((w, i) => { const n = Number(w); if (i % 2 === 0) d += `M${x} 0h${n}v${height}h-${n}z`; x += n; });
  const total = x + quiet;
  return `<svg class="barcode" role="img" aria-label="${label}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${height}" width="${total * module}" height="${height}" preserveAspectRatio="none" shape-rendering="crispEdges"><rect width="${total}" height="${height}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

module.exports = { newCode, normalizeCode, qrMatrix, qrSvg, code128Values, code128Svg, C128 };
