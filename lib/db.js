// SQLite data layer (Node's built-in node:sqlite, no native build step).
// One database holds every gym. Every gym-owned row carries gym_id and every query filters on it.
// Times of classes and shifts are the gym's local wall-clock time ("YYYY-MM-DDTHH:MM" / "HH:MM").
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'zeengym.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS gyms (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  address TEXT,
  timezone TEXT NOT NULL DEFAULT 'America/Vancouver',
  currency TEXT NOT NULL DEFAULT 'cad',
  color TEXT NOT NULL DEFAULT '#d9480f',
  logo_file TEXT,
  welcome_msg TEXT NOT NULL DEFAULT 'Hey {first}, have a great workout!',
  waiver_text TEXT,
  booking_window_days INTEGER NOT NULL DEFAULT 7,     -- how far ahead members can book classes
  cancel_cutoff_hours INTEGER NOT NULL DEFAULT 2,     -- cancelling later than this counts as a late cancel
  cancel_notice_days INTEGER NOT NULL DEFAULT 0,      -- membership cancellation notice (0 = end of the paid period)
  past_due_entry INTEGER NOT NULL DEFAULT 1,          -- 1 = members with a failed payment can still check in (staff are alerted)
  capacity INTEGER,                                   -- people allowed in the gym at once (for the "how busy" meter)
  stripe_account_id TEXT,
  stripe_charges_enabled INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- platform = the owner of Zeen Gym itself; admin and staff work at a gym; member = a gym user with the phone app.
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER REFERENCES gyms(id),
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  phone TEXT,
  password_hash TEXT,
  role TEXT NOT NULL CHECK (role IN ('platform','admin','staff','member')),
  title TEXT,                                         -- staff job title: Front desk, Trainer, Manager
  color TEXT,                                         -- staff colour on the schedule
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

-- Also used for "set your password" invites (purpose = invite).
CREATE TABLE IF NOT EXISTS password_resets (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  user_id INTEGER REFERENCES users(id),               -- set once they have the phone app
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL DEFAULT '',
  email TEXT,
  phone TEXT,
  birthdate TEXT,                                     -- YYYY-MM-DD
  address TEXT,
  photo_file TEXT,
  code TEXT NOT NULL UNIQUE,                          -- what the QR code and barcode on their card hold
  injuries TEXT,
  medical_conditions TEXT,
  medications TEXT,
  allergies TEXT,
  staff_notes TEXT,                                   -- staff only, never shown to the member
  waiver_signed_at TEXT,
  waiver_file TEXT,                                   -- the signature, as a PNG
  waiver_text TEXT,                                   -- the exact waiver they signed
  active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS members_gym ON members(gym_id, last_name, first_name);

CREATE TABLE IF NOT EXISTS emergency_contacts (
  id INTEGER PRIMARY KEY,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  relationship TEXT,
  phone TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);

-- What a gym sells. interval: month | year | once (a pass for a set number of days).
CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  name TEXT NOT NULL,
  description TEXT,
  price_cents INTEGER NOT NULL,
  interval TEXT NOT NULL DEFAULT 'month' CHECK (interval IN ('month','year','once')),
  pass_days INTEGER,                                  -- for interval=once: how many days it lasts
  classes_per_month INTEGER,                          -- NULL = unlimited classes, 0 = gym floor only
  signup_fee_cents INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- status: pending (waiting for the first payment) | active | past_due | frozen | canceled (ends at end_date) | ended
-- method: card | bank | cash | comp | sim (no Stripe key on this server: payments are simulated)
CREATE TABLE IF NOT EXISTS memberships (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  member_id INTEGER NOT NULL REFERENCES members(id),
  plan_id INTEGER NOT NULL REFERENCES plans(id),
  status TEXT NOT NULL DEFAULT 'pending',
  method TEXT NOT NULL DEFAULT 'card',
  price_cents INTEGER NOT NULL,
  start_date TEXT NOT NULL,
  paid_through TEXT,                                  -- last day covered by a payment
  end_date TEXT,                                      -- set when cancelled: last day they can come in
  frozen_until TEXT,
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  checkout_url TEXT,
  canceled_at TEXT,
  cancel_reason TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS memberships_member ON memberships(member_id, status);
CREATE INDEX IF NOT EXISTS memberships_sub ON memberships(stripe_subscription_id);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  member_id INTEGER NOT NULL REFERENCES members(id),
  membership_id INTEGER REFERENCES memberships(id),
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'paid',                -- paid | failed | refunded
  method TEXT,
  description TEXT,
  stripe_invoice_id TEXT UNIQUE,
  recorded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS payments_member ON payments(member_id, id);

CREATE TABLE IF NOT EXISTS checkins (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  member_id INTEGER NOT NULL REFERENCES members(id),
  at TEXT NOT NULL DEFAULT (datetime('now')),         -- UTC
  local_at TEXT NOT NULL,                             -- gym local "YYYY-MM-DDTHH:MM"
  method TEXT NOT NULL DEFAULT 'kiosk',               -- kiosk | desk
  allowed INTEGER NOT NULL DEFAULT 1,
  reason TEXT,                                        -- why they were turned away / what staff were told
  by_user INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS checkins_gym ON checkins(gym_id, local_at);
CREATE INDEX IF NOT EXISTS checkins_member ON checkins(member_id, local_at);

CREATE TABLE IF NOT EXISTS class_types (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  name TEXT NOT NULL,
  description TEXT,
  color TEXT NOT NULL DEFAULT '#d9480f',
  duration_min INTEGER NOT NULL DEFAULT 45,
  capacity INTEGER NOT NULL DEFAULT 20,
  active INTEGER NOT NULL DEFAULT 1
);

-- A class that repeats every week. Sessions are created from it a few weeks ahead.
CREATE TABLE IF NOT EXISTS class_series (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  class_type_id INTEGER NOT NULL REFERENCES class_types(id),
  weekday INTEGER NOT NULL,                           -- 0 = Sunday
  start_hm TEXT NOT NULL,
  instructor_id INTEGER REFERENCES users(id),
  room TEXT,
  capacity INTEGER,
  starts_on TEXT NOT NULL,
  ends_on TEXT,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS class_sessions (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  class_type_id INTEGER NOT NULL REFERENCES class_types(id),
  series_id INTEGER REFERENCES class_series(id),
  starts_at TEXT NOT NULL,
  duration_min INTEGER NOT NULL,
  instructor_id INTEGER REFERENCES users(id),
  room TEXT,
  capacity INTEGER NOT NULL,
  canceled INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  UNIQUE (series_id, starts_at)
);
CREATE INDEX IF NOT EXISTS sessions_gym ON class_sessions(gym_id, starts_at);

-- status: booked | waitlist | canceled | attended | no_show
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY,
  session_id INTEGER NOT NULL REFERENCES class_sessions(id) ON DELETE CASCADE,
  member_id INTEGER NOT NULL REFERENCES members(id),
  status TEXT NOT NULL,
  late_cancel INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (session_id, member_id)
);
CREATE INDEX IF NOT EXISTS bookings_member ON bookings(member_id, status);

CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  date TEXT NOT NULL,
  start_hm TEXT NOT NULL,
  end_hm TEXT NOT NULL,
  label TEXT,                                         -- Front desk, Open, Close, Cleaning, PT
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS shifts_gym ON shifts(gym_id, date);

CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  body TEXT NOT NULL,
  until TEXT,                                         -- YYYY-MM-DD, NULL = until removed
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A tablet set up as a check-in station. It holds this token in a cookie instead of a staff sign-in.
CREATE TABLE IF NOT EXISTS kiosks (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  token TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  last_seen TEXT,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS stripe_events (id TEXT PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS backup_files (path TEXT PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')));
`);

// Columns added after launch go here (CREATE TABLE IF NOT EXISTS doesn't add them to an existing database).
const addColumn = (table, col, def) => { if (!db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`); };

// 2026-12-08: membership types and court tiers. access: gym | court | both (gym and court).
addColumn('plans', 'access', "TEXT NOT NULL DEFAULT 'gym'");
addColumn('plans', 'court_sports', "TEXT NOT NULL DEFAULT 'both'");   // both | tennis | pickleball
addColumn('plans', 'court_bookings_per_week', 'INTEGER');             // NULL = unlimited
addColumn('plans', 'court_advance_days', 'INTEGER NOT NULL DEFAULT 3'); // how many days ahead they can book
addColumn('plans', 'court_max_minutes', 'INTEGER NOT NULL DEFAULT 90'); // longest single booking
addColumn('gyms', 'court_open', "TEXT NOT NULL DEFAULT '06:00'");
addColumn('gyms', 'court_close', "TEXT NOT NULL DEFAULT '22:00'");
addColumn('gyms', 'court_slot_minutes', 'INTEGER NOT NULL DEFAULT 30');  // bookings start on these steps
addColumn('gyms', 'court_cancel_hours', 'INTEGER NOT NULL DEFAULT 12');  // later than this = late cancel (still counts)
addColumn('gyms', 'court_guests', 'INTEGER NOT NULL DEFAULT 1');         // 1 = non-members can be named as players
addColumn('gyms', 'court_count_all', 'INTEGER NOT NULL DEFAULT 0');      // 1 = a booking counts for every member named, not just the booker
addColumn('gyms', 'court_directory', 'INTEGER NOT NULL DEFAULT 1');      // 1 = members can find other members by name when naming players

// 2026-12-08: court waitlist, holds, check-in and no-shows.
addColumn('gyms', 'court_hold_minutes', 'INTEGER NOT NULL DEFAULT 30');    // how long a freed court is held for the next person waiting
addColumn('gyms', 'court_release_minutes', 'INTEGER NOT NULL DEFAULT 15'); // no check-in this long after the start = released (0 = never)
addColumn('gyms', 'court_strikes', 'INTEGER NOT NULL DEFAULT 3');          // this many no-shows ... (0 = no suspensions)
addColumn('gyms', 'court_strike_days', 'INTEGER NOT NULL DEFAULT 30');     // ... within this many days ...
addColumn('gyms', 'court_suspend_days', 'INTEGER NOT NULL DEFAULT 7');     // ... pauses court booking for this many days
addColumn('members', 'court_strikes_cleared_at', 'TEXT');                 // staff forgave no-shows up to this local time
db.exec(`
-- kind: both = a tennis court that can be split into two pickleball courts (halves 1 and 2);
--       tennis = tennis only; pickleball = a single pickleball court.
CREATE TABLE IF NOT EXISTS courts (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'both' CHECK (kind IN ('both','tennis','pickleball')),
  indoor INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);
-- half: 0 = the whole court (tennis, or a pickleball-only court); 1 or 2 = one pickleball half of a split court.
CREATE TABLE IF NOT EXISTS court_bookings (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  court_id INTEGER NOT NULL REFERENCES courts(id),
  sport TEXT NOT NULL CHECK (sport IN ('tennis','pickleball')),
  half INTEGER NOT NULL DEFAULT 0,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  member_id INTEGER REFERENCES members(id),          -- the member who booked (counts against their week)
  booked_by INTEGER REFERENCES users(id),            -- the login that made it (member or staff)
  source TEXT NOT NULL DEFAULT 'app',                -- app | desk | phone
  status TEXT NOT NULL DEFAULT 'booked',             -- booked | canceled
  late_cancel INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  canceled_at TEXT
);
CREATE INDEX IF NOT EXISTS court_bookings_day ON court_bookings(gym_id, starts_at);
CREATE INDEX IF NOT EXISTS court_bookings_member ON court_bookings(member_id, starts_at);
-- Everyone playing. member_id for members, guest_name for anyone else.
CREATE TABLE IF NOT EXISTS court_players (
  id INTEGER PRIMARY KEY,
  booking_id INTEGER NOT NULL REFERENCES court_bookings(id) ON DELETE CASCADE,
  member_id INTEGER REFERENCES members(id),
  guest_name TEXT,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS court_players_member ON court_players(member_id);
-- Waiting for a full time. status: waiting | offered | booked | expired | removed. When a court frees up the first
-- person waiting gets a 'held' booking (court_bookings.status='held', hold_expires) to confirm by naming players.
CREATE TABLE IF NOT EXISTS court_waitlist (
  id INTEGER PRIMARY KEY,
  gym_id INTEGER NOT NULL REFERENCES gyms(id),
  member_id INTEGER NOT NULL REFERENCES members(id),
  sport TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  duration INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  booking_id INTEGER REFERENCES court_bookings(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS court_waitlist_open ON court_waitlist(gym_id, status, starts_at);
`);
addColumn('court_bookings', 'hold_expires', 'TEXT');   // local time a 'held' booking lapses
addColumn('court_bookings', 'checked_in_at', 'TEXT');  // local time someone playing scanned in (or staff checked them in)
addColumn('court_bookings', 'no_show', 'INTEGER NOT NULL DEFAULT 0');

// node:sqlite rejects undefined, so it becomes NULL.
const clean = (params) => params.map(p => (p === undefined ? null : typeof p === 'boolean' ? Number(p) : p));
const one = (sql, ...p) => db.prepare(sql).get(...clean(p));
const all = (sql, ...p) => db.prepare(sql).all(...clean(p));
const run = (sql, ...p) => db.prepare(sql).run(...clean(p));

function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

const getSetting = (k, dflt = null) => one('SELECT value FROM settings WHERE key=?', k)?.value ?? dflt;
const setSetting = (k, v) => run('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', k, String(v));

module.exports = { db, one, all, run, tx, getSetting, setSetting, DATA_DIR };
