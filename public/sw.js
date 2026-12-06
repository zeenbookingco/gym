// Zeen Gym service worker. It lets phones install the site as an app and shows a friendly page when there's
// no signal. Pages are never stored on the phone (they hold private details); only the offline page,
// the stylesheet and the icon are kept.
const CACHE = 'zg-shell-v1';
const SHELL = ['/static/offline.html', '/static/style.css', '/static/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || req.mode !== 'navigate') return; // everything else goes straight to the network
  e.respondWith(fetch(req).catch(() => caches.match('/static/offline.html')));
});
