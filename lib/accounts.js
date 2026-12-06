// Logins for staff and members. Nobody picks a password at the desk: they get an email link to set their own
// (the same link type as "forgot password", valid for 14 days for invites, 2 hours for resets).
const crypto = require('node:crypto');
const { one, run } = require('./db');
const mailer = require('./mailer');
const { baseUrl } = require('./stripe');

function resetLink(req, userId, hours) {
  const t = crypto.randomBytes(24).toString('hex');
  run('INSERT INTO password_resets (token, user_id, expires_at) VALUES (?,?,?)', t, userId, Date.now() + hours * 3600_000);
  return `${baseUrl(req)}/reset/${t}`;
}

// Gives a member the phone app. Returns the link (also emailed) or throws a message for staff.
async function inviteMember(req, gym, member) {
  if (!member.email) throw new Error('Add their email address first.');
  let user = member.user_id && one('SELECT * FROM users WHERE id=?', member.user_id);
  if (!user) {
    const taken = one('SELECT * FROM users WHERE email=?', member.email);
    if (taken && !(taken.role === 'member' && taken.gym_id === gym.id && !one('SELECT 1 FROM members WHERE user_id=? AND id<>?', taken.id, member.id))) {
      throw new Error('That email already has a login (maybe at another gym, or as staff). Use a different email for this member.');
    }
    user = taken || one('SELECT * FROM users WHERE id=?', run('INSERT INTO users (gym_id, email, name, phone, role) VALUES (?,?,?,?,?)',
      gym.id, member.email, `${member.first_name} ${member.last_name}`.trim(), member.phone, 'member').lastInsertRowid);
    run('UPDATE members SET user_id=? WHERE id=?', user.id, member.id);
  }
  const link = resetLink(req, user.id, 14 * 24);
  await mailer.send({ to: member.email, fromName: gym.name, subject: `Your ${gym.name} app`,
    text: `Hi ${member.first_name},\n\nWelcome to ${gym.name}! Set a password to start using the app, where you can book classes, see your membership and payments, and show your check-in code:\n\n${link}\n\nOn your phone, open the link, then choose "Add to Home Screen" so the app sits next to your others.\n\nThis link works for 14 days.\n\n${gym.name}` });
  return link;
}

async function inviteStaff(req, gym, { name, email, role, title, phone }) {
  if (!name || !/^\S+@\S+\.\S+$/.test(email || '')) throw new Error('Enter a name and a valid email.');
  if (one('SELECT 1 FROM users WHERE email=?', email)) throw new Error('That email already has a login.');
  const id = run('INSERT INTO users (gym_id, email, name, phone, role, title, color) VALUES (?,?,?,?,?,?,?)',
    gym.id, email, name, phone || null, role === 'admin' ? 'admin' : 'staff', title || null, pickColor(gym.id)).lastInsertRowid;
  const link = resetLink(req, id, 14 * 24);
  await mailer.send({ to: email, fromName: gym.name, subject: `You've been added to ${gym.name} on Zeen Gym`,
    text: `Hi ${name.split(' ')[0]},\n\nYou now have a staff login for ${gym.name}. Set your password here:\n\n${link}\n\nThis link works for 14 days.` });
  return { id, link };
}

const PALETTE = ['#2563eb', '#16a34a', '#9333ea', '#db2777', '#0891b2', '#ca8a04', '#dc2626', '#4f46e5', '#059669', '#ea580c'];
function pickColor(gymId) {
  const n = one(`SELECT COUNT(*) n FROM users WHERE gym_id=? AND role IN ('admin','staff')`, gymId).n;
  return PALETTE[n % PALETTE.length];
}

module.exports = { resetLink, inviteMember, inviteStaff, PALETTE };
