// Gym logos, member photos and signed waivers. The browser shrinks photos before sending them
// (public/app.js), so they arrive as data: URLs. Files live in data/uploads/<gym>/.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DATA_DIR } = require('./db');

const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_BYTES = 8 * 1024 * 1024;
const NAME = /^[a-f0-9]{24}\.(jpg|png|webp)$/;

// Returns the stored file name, or throws a message fit to show the user.
function saveDataUrl(gymId, dataUrl) {
  const m = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl || ''));
  if (!m) throw new Error('That photo couldn’t be read. Try another one.');
  const mime = m[1].toLowerCase();
  if (!TYPES[mime]) throw new Error('Use a photo (JPEG, PNG or WebP).');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > MAX_BYTES) throw new Error('That photo is over 8 MB.');
  // Check the file really is what it says it is.
  const sig = buf.subarray(0, 12).toString('latin1');
  const ok = { 'image/jpeg': sig.startsWith('\xff\xd8'), 'image/png': sig.startsWith('\x89PNG'), 'image/webp': sig.startsWith('RIFF') && sig.slice(8) === 'WEBP' }[mime];
  if (!ok) throw new Error('That file doesn’t look like a photo.');
  const dir = path.join(UPLOAD_DIR, String(Number(gymId)));
  fs.mkdirSync(dir, { recursive: true });
  const file = `${crypto.randomBytes(12).toString('hex')}.${TYPES[mime]}`;
  fs.writeFileSync(path.join(dir, file), buf);
  return file;
}

function removeFile(gymId, file) {
  if (!file || !NAME.test(file)) return;
  fs.rmSync(path.join(UPLOAD_DIR, String(Number(gymId)), file), { force: true });
}

function filePath(gymId, file) {
  if (!NAME.test(String(file))) return null;
  const p = path.join(UPLOAD_DIR, String(Number(gymId)), file);
  return fs.existsSync(p) ? p : null;
}

module.exports = { saveDataUrl, removeFile, filePath };
