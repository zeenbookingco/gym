// Live updates with Server-Sent Events (built into every browser, no library). Each open staff desk page holds one
// stream; the server pushes check-ins as they happen and class booking changes.

const crypto = require('node:crypto');

const gyms = new Map(); // gymId -> Map(clientId -> { res, userId })
const closeHooks = [];   // functions(gymId, clientId) run when a stream closes

function subscribe(req, res, gymId, userId) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // stop proxies from holding the stream back
  });
  const clientId = crypto.randomBytes(9).toString('hex');
  if (!gyms.has(gymId)) gyms.set(gymId, new Map());
  gyms.get(gymId).set(clientId, { res, userId });
  write(res, 'hello', { clientId });
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(ping);
    const m = gyms.get(gymId);
    if (m) { m.delete(clientId); if (!m.size) gyms.delete(gymId); }
    for (const fn of closeHooks) { try { fn(gymId, clientId); } catch (e) { console.error(e); } }
  });
}

function write(res, type, data) {
  res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
}

// To everyone at the gym, or only to some of them.
function publish(gymId, type, data, { userIds, except } = {}) {
  const m = gyms.get(gymId);
  if (!m) return;
  for (const [id, c] of m) {
    if (id === except) continue;
    if (userIds && !userIds.includes(c.userId)) continue;
    write(c.res, type, data);
  }
}

// To one open page. Returns false if it has gone.
function sendTo(gymId, clientId, type, data) {
  const c = gyms.get(gymId)?.get(clientId);
  if (!c) return false;
  write(c.res, type, data);
  return true;
}

const clientUser = (gymId, clientId) => gyms.get(gymId)?.get(clientId)?.userId ?? null;
const onClose = (fn) => closeHooks.push(fn);
const onlineUsers = (gymId) => new Set([...(gyms.get(gymId)?.values() || [])].map(c => c.userId));

module.exports = { subscribe, publish, sendTo, clientUser, onClose, onlineUsers };
