// Shared page behaviour: toasts, JSON posts, photo shrinking, confirmations, clickable table rows and the
// service worker that makes the member app installable.
(function () {
  const body = document.body;
  const zg = window.zg = {
    esc: (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    toast(msg, { err = false, ms } = {}) {
      const t = document.createElement('div');
      t.className = 'toast' + (err ? ' err' : '');
      t.textContent = msg;
      t.setAttribute('role', 'status');
      body.appendChild(t);
      setTimeout(() => t.remove(), ms || (err ? 5000 : 3500));
    },
    async api(url, data) {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(data || {}) });
      const j = await r.json().catch(() => ({ error: 'Something went wrong.' }));
      if (r.status === 401) { location.href = '/login?next=' + encodeURIComponent(location.pathname); throw new Error('Signed out'); }
      if (!r.ok) throw new Error(j.error || 'Something went wrong.');
      return j;
    },
    // Shrinks a photo in the browser so uploads are quick. square=true crops the middle (member photos).
    shrink(source, max = 900, { square = false, png = false } = {}) {
      const draw = (img, w, h) => {
        const c = document.createElement('canvas');
        if (square) {
          const side = Math.min(w, h), out = Math.min(max, side);
          c.width = c.height = out;
          c.getContext('2d').drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, out, out);
        } else {
          const scale = Math.min(1, max / Math.max(w, h));
          c.width = Math.round(w * scale); c.height = Math.round(h * scale);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        }
        return png ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.86);
      };
      if (source instanceof HTMLVideoElement) return Promise.resolve(draw(source, source.videoWidth, source.videoHeight));
      return new Promise((resolve, reject) => {
        const img = new Image();
        const url = URL.createObjectURL(source);
        img.onload = () => { URL.revokeObjectURL(url); resolve(draw(img, img.naturalWidth, img.naturalHeight)); };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file isn’t a photo this browser can open.')); };
        img.src = url;
      });
    },
  };

  document.addEventListener('submit', (e) => {
    const msg = e.target.dataset && e.target.dataset.confirm;
    if (msg && !confirm(msg)) e.preventDefault();
  });

  document.addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-href]');
    if (tr && !e.target.closest('a, button, input, select, form')) location.href = tr.dataset.href;
  });

  if ('serviceWorker' in navigator && body.dataset.role === 'member') navigator.serviceWorker.register('/sw.js').catch(() => {});
  void zg;
  // Membership plan form: show the court tier only for court plans, classes only for gym plans.
  document.querySelectorAll('select[data-access]').forEach(sel => {
    const f = sel.closest('form');
    const sync = () => {
      f.querySelectorAll('[data-court-only]').forEach(el => { el.hidden = sel.value === 'gym'; });
      f.querySelectorAll('[data-gym-only]').forEach(el => { el.hidden = sel.value === 'court'; });
    };
    sel.addEventListener('change', sync); sync();
  });
})();
