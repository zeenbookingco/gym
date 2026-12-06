const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { qrMatrix, newCode, code128Values, C128, normalizeCode } = require('../lib/codes');
const jsQR = require(path.join(__dirname, '..', 'public', 'vendor', 'jsQR.js'));

function decode(text) {
  const m = qrMatrix(text);
  const scale = 8, quiet = 4, n = (m.length + quiet * 2) * scale;
  const px = new Uint8ClampedArray(n * n * 4).fill(255);
  m.forEach((row, y) => row.forEach((dark, x) => {
    if (!dark) return;
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
      const o = (((y + quiet) * scale + dy) * n + (x + quiet) * scale + dx) * 4;
      px[o] = px[o + 1] = px[o + 2] = 0;
    }
  }));
  return jsQR(px, n, n)?.data;
}

test('QR codes decode for every version', () => {
  for (const t of [newCode(), 'hello', 'x'.repeat(25), 'https://gym.zeenbookingco.com/me?x=' + 'a'.repeat(30), 'y'.repeat(60), 'z'.repeat(84), 'w'.repeat(106)]) {
    assert.equal(decode(t), t);
  }
});

test('Code 128 widths are valid', () => {
  C128.slice(0, 106).forEach(w => assert.equal([...w].reduce((a, b) => a + Number(b), 0), 11));
  assert.equal(C128[106].split('').reduce((a, b) => a + Number(b), 0), 13);
  assert.deepEqual(code128Values('A'), [104, 33, (104 + 33) % 103, 106]);
});

test('codes normalise', () => {
  assert.equal(normalizeCode(' zgab-12 \n'), 'ZGAB12');
  assert.match(newCode(), /^ZG[A-Z2-9]{8}$/);
});
