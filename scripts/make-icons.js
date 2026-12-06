// Draws the app icons (the orange square with the white Z from public/icon.svg) as PNG files, because phones'
// home screens want PNGs. No image libraries: shapes are drawn pixel by pixel and saved with node:zlib.
// Run: node scripts/make-icons.js  (the PNGs are committed, so this only needs re-running if the icon changes)
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const BLUE = [0xd9, 0x48, 0x0f]; // Zeen Gym orange
const WHITE = [255, 255, 255];
// The Z from icon.svg, in its 64x64 drawing: M18 18 h28 L22 46 h24, stroke 7, round ends.
const Z = [[18, 18], [46, 18], [22, 46], [46, 46]];

function distToSeg(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// size: output pixels. full: fill the whole square (maskable / Apple icons, which the phone rounds itself).
// inset: how much to shrink the Z (above 1 for the full-bleed icons so the Z survives circle masks).
function draw(size, { full = false, inset = 1 } = {}) {
  const S = 4; // 4x4 samples per pixel for smooth edges
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let bg = 0, fg = 0;
    for (let sy = 0; sy < S; sy++) for (let sx = 0; sx < S; sx++) {
      const u = ((x + (sx + 0.5) / S) / size) * 64, v = ((y + (sy + 0.5) / S) / size) * 64;
      let inside = true;
      if (!full) { // rounded square, radius 14
        const cx = Math.min(Math.max(u, 14), 50), cy = Math.min(Math.max(v, 14), 50);
        inside = Math.hypot(u - cx, v - cy) <= 14;
      }
      if (!inside) continue;
      bg++;
      const zu = 32 + (u - 32) * inset, zv = 32 + (v - 32) * inset;
      for (let i = 0; i < Z.length - 1; i++) if (distToSeg(zu, zv, Z[i], Z[i + 1]) <= 3.5) { fg++; break; }
    }
    const n = S * S, o = (y * size + x) * 4;
    const a = bg / n, w = bg ? fg / bg : 0;
    for (let c = 0; c < 3; c++) px[o + c] = Math.round(BLUE[c] * (1 - w) + WHITE[c] * w);
    px[o + 3] = Math.round(a * 255);
  }
  return png(size, px);
}

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const out = path.join(__dirname, '..', 'public');
const files = {
  'icon-192.png': draw(192),
  'icon-512.png': draw(512),
  'icon-maskable-512.png': draw(512, { full: true, inset: 1.2 }),
  'apple-touch-icon.png': draw(180, { full: true, inset: 1.1 }),
};
for (const [name, buf] of Object.entries(files)) { fs.writeFileSync(path.join(out, name), buf); console.log(name, buf.length, 'bytes'); }
