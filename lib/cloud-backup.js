// Nightly offsite backup to an S3-compatible bucket (Backblaze B2, Cloudflare R2, AWS S3), so losing the server
// doesn't lose every gym's data. Each run uploads zeen-gym/db/<timestamp>.db.gz (a consistent copy made with
// VACUUM INTO, safe while the app is writing, gzipped), then any logos, member photos and waivers not uploaded before, to
// zeen-gym/uploads/<gym>/<file>. Photo names are random and never reused, so each one only goes up once.
// Off until BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET, BACKUP_S3_KEY_ID and BACKUP_S3_SECRET are set. The app only ever
// uploads, so the key can be write-only; old backups are expired by the bucket's lifecycle rule, not by this code.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { db, all, run } = require('./db');
const mailer = require('./mailer');

const env = (k) => (process.env[k] || '').trim();
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const STATUS_PATH = path.join(DATA_DIR, 'cloud-backup.json');
const PREFIX = 'zeen-gym/';
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const HOUR = 60 * 60 * 1000;

const isConfigured = () => Boolean(env('BACKUP_S3_ENDPOINT') && env('BACKUP_S3_BUCKET') && env('BACKUP_S3_KEY_ID') && env('BACKUP_S3_SECRET'));

// B2/AWS endpoints name their region and the signature must match it; R2 uses "auto". BACKUP_S3_REGION overrides.
function region() {
  if (env('BACKUP_S3_REGION')) return env('BACKUP_S3_REGION');
  const m = env('BACKUP_S3_ENDPOINT').match(/s3\.([a-z0-9-]+)\.(backblazeb2|amazonaws)\.com/);
  return m ? m[1] : 'auto';
}

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const encodeSegment = (s) => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());

// AWS Signature V4 for a path-style request (endpoint/bucket/key), which B2, R2 and S3 all accept.
function signRequest({ method, url, body, accessKeyId, secret, region: reg, now = new Date() }) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const payloadHash = sha256(body);
  const canonical = [method, url.pathname, '', `host:${url.host}`, `x-amz-content-sha256:${payloadHash}`, `x-amz-date:${amzDate}`, '',
    'host;x-amz-content-sha256;x-amz-date', payloadHash].join('\n');
  const scope = `${day}/${reg}/s3/aws4_request`;
  const key = hmac(hmac(hmac(hmac('AWS4' + secret, day), reg), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n')).digest('hex');
  return {
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=${signature}`,
  };
}

async function putObject(key, body, contentType) {
  const base = env('BACKUP_S3_ENDPOINT').replace(/\/+$/, '');
  const url = new URL(`${base.includes('://') ? base : 'https://' + base}/${encodeSegment(env('BACKUP_S3_BUCKET'))}/${key.split('/').map(encodeSegment).join('/')}`);
  const r = await fetch(url, {
    method: 'PUT',
    headers: { ...signRequest({ method: 'PUT', url, body, accessKeyId: env('BACKUP_S3_KEY_ID'), secret: env('BACKUP_S3_SECRET'), region: region() }), 'Content-Type': contentType },
    body,
    signal: AbortSignal.timeout(5 * 60 * 1000),
  });
  if (!r.ok) {
    const text = await r.text();
    throw new Error(`Storage upload failed (${r.status}): ${(text.match(/<Message>([^<]*)<\/Message>/) || [])[1] || text.slice(0, 300)}`);
  }
}

function buildArchive() {
  const tmp = path.join(os.tmpdir(), `zeen-backup-${process.pid}-${Date.now()}.db`);
  try {
    db.exec(`VACUUM INTO '${tmp}'`);
    return zlib.gzipSync(fs.readFileSync(tmp));
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// Uploads every logo/photo that isn't in the bucket yet. Returns how many went up this run.
run("CREATE TABLE IF NOT EXISTS backup_files (path TEXT PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')))");
async function backupUploads() {
  const done = new Set(all('SELECT path FROM backup_files').map(r => r.path));
  let n = 0;
  let gyms = [];
  try { gyms = fs.readdirSync(UPLOAD_DIR).filter(d => /^\d+$/.test(d)); } catch { return 0; }
  for (const gym of gyms) {
    for (const file of fs.readdirSync(path.join(UPLOAD_DIR, gym))) {
      const rel = `${gym}/${file}`;
      const ext = file.split('.').pop();
      if (done.has(rel) || !TYPES[ext]) continue;
      let body;
      try { body = fs.readFileSync(path.join(UPLOAD_DIR, gym, file)); } catch { continue; } // deleted meanwhile
      await putObject(`${PREFIX}uploads/${rel}`, body, TYPES[ext]);
      run('INSERT OR IGNORE INTO backup_files (path) VALUES (?)', rel);
      n++;
    }
  }
  return n;
}

function readStatus() {
  try { return JSON.parse(fs.readFileSync(STATUS_PATH, 'utf8')); } catch { return {}; }
}

function writeStatus(status) {
  try { fs.writeFileSync(STATUS_PATH, JSON.stringify(status, null, 2)); }
  catch (e) { console.error('[cloud-backup] could not save status:', e.message); }
}

// Emails the platform owner(s) when backups fail, at most once a day while they keep failing.
async function alertOwners(status) {
  if (status.lastAlertAt && Date.now() - Date.parse(status.lastAlertAt) < 24 * HOUR) return;
  status.lastAlertAt = new Date().toISOString();
  const since = status.lastSuccessAt ? `The last successful backup was ${new Date(status.lastSuccessAt).toUTCString()}.` : 'No backup has succeeded yet.';
  for (const u of all(`SELECT email FROM users WHERE role='platform' AND active=1`)) {
    await mailer.send({ to: u.email, subject: 'Zeen Gym offsite backup failed',
      text: `The nightly offsite backup failed:\n\n${status.lastError}\n\n${since}\n\nIt retries every hour. You can also try it from the Platform page ("Back up now").` })
      .catch(e => console.error('[cloud-backup] alert email failed:', e.message));
  }
}

// Single-flight: "Back up now" during a scheduled run waits for that run instead of uploading twice.
let running = null;
function runBackup() {
  if (!isConfigured()) return Promise.reject(new Error('Offsite backup is not set up (BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET, BACKUP_S3_KEY_ID, BACKUP_S3_SECRET).'));
  running ??= (async () => {
    const status = readStatus();
    status.lastAttemptAt = new Date().toISOString();
    try {
      const body = buildArchive();
      const key = `${PREFIX}db/${status.lastAttemptAt.replace(/[:.]/g, '-')}.db.gz`;
      await putObject(key, body, 'application/gzip');
      const photos = await backupUploads();
      Object.assign(status, { lastSuccessAt: status.lastAttemptAt, lastKey: key, lastBytes: body.length, lastPhotos: photos, lastError: null, lastAlertAt: null });
      return status;
    } catch (e) {
      status.lastError = e.message;
      await alertOwners(status);
      throw e;
    } finally {
      writeStatus(status);
    }
  })().finally(() => { running = null; });
  return running;
}

// Checks hourly and backs up whenever the last success is over 23 hours old, so a deploy neither skips a night
// nor uploads an extra copy, and a failed run retries an hour later.
function startSchedule() {
  if (!isConfigured()) return;
  const tick = () => {
    const { lastSuccessAt } = readStatus();
    if (lastSuccessAt && Date.now() - Date.parse(lastSuccessAt) < 23 * HOUR) return;
    runBackup().catch(e => console.error('[cloud-backup] backup failed:', e.message));
  };
  setTimeout(tick, 5 * 60 * 1000).unref();
  setInterval(tick, HOUR).unref();
}

module.exports = { isConfigured, runBackup, startSchedule, readStatus, signRequest, buildArchive };
