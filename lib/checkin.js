// Checking a member in, from the kiosk scanner or the desk. The kiosk greets them by first name with their photo;
// staff get every check-in live on the Today page, with alerts (payment failed, medical notes) where they matter.
const { one, run } = require('./db');
const { nowLocal, today, prettyTime } = require('./time');
const G = require('./gyms');
const C = require('./classes');
const K = require('./courts');
const realtime = require('./realtime');

const MILESTONES = new Set([10, 25, 50, 100, 150, 200, 250, 300, 400, 500, 750, 1000]);
const REPEAT_MINUTES = 3; // a second scan this soon (scanner double-read, or tapping twice) isn't a new visit

const ordinal = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
const photoUrl = (gym, m) => (m.photo_file ? `/uploads/${gym.id}/${m.photo_file}` : null);
const hasMedical = (m) => Boolean((m.injuries || '').trim() || (m.medical_conditions || '').trim() || (m.allergies || '').trim() || (m.medications || '').trim());

function checkIn(gym, member, { method = 'kiosk', by = null } = {}) {
  const now = nowLocal(gym.timezone);
  const recent = one(`SELECT * FROM checkins WHERE member_id=? AND allowed=1 AND at > datetime('now', ?) ORDER BY id DESC LIMIT 1`, member.id, `-${REPEAT_MINUTES} minutes`);
  const ms = G.currentMembership(member.id);
  const a = G.access(gym, member, ms);
  const greeting = (gym.welcome_msg || 'Hey {first}, have a great workout!').replaceAll('{first}', member.first_name);

  if (recent && a.level !== 'deny') return { level: a.level, repeat: true, first: member.first_name, photo: photoUrl(gym, member), message: greeting, extras: [] };

  const allowed = a.level !== 'deny';
  run('INSERT INTO checkins (gym_id, member_id, local_at, method, allowed, reason, by_user) VALUES (?,?,?,?,?,?,?)',
    gym.id, member.id, now, method, allowed ? 1 : 0, a.reason || a.note || null, by);

  const extras = [];
  if (allowed) {
    const visits = one('SELECT COUNT(*) n FROM checkins WHERE member_id=? AND allowed=1', member.id).n;
    if (member.birthdate && member.birthdate.slice(5) === today(gym.timezone).slice(5)) extras.push('🎂 Happy birthday!');
    if (MILESTONES.has(visits)) extras.push(`🎉 That’s your ${ordinal(visits)} visit!`);
    else {
      const week = one(`SELECT COUNT(DISTINCT substr(local_at,1,10)) n FROM checkins WHERE member_id=? AND allowed=1 AND local_at >= date(?, 'weekday 1', '-7 days')`, member.id, now.slice(0, 10)).n;
      if (week >= 3) extras.push(`🔥 ${ordinal(week)} workout this week`);
    }
    for (const c of C.markAttendanceOnCheckin(gym, member.id)) extras.push(`You’re checked in for ${c.name} at ${c.starts_at.slice(11)}`);
    for (const b of K.checkInCourts(gym, member.id)) extras.push(`${b.sport === 'tennis' ? '🎾' : '🏓'} You’re checked in: ${b.spot} at ${prettyTime(b.starts_at)}`);
  }

  realtime.publish(gym.id, 'checkin', {
    memberId: member.id, name: `${member.first_name} ${member.last_name}`.trim(), photo: photoUrl(gym, member), at: prettyTime(now),
    level: a.level, reason: a.reason || a.note || '', medical: hasMedical(member), plan: ms?.plan_name || '', method,
  });

  return {
    level: a.level, first: member.first_name, photo: photoUrl(gym, member), extras,
    message: allowed ? greeting : `Hi ${member.first_name}, please see the front desk.`,
  };
}

module.exports = { checkIn, hasMedical, photoUrl };
