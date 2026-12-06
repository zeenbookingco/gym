// Staff desk: find-a-member box (check in, or add to a class), and live check-ins on the Today page.
(function () {
  const { esc, toast, api } = window.zg;
  const form = document.getElementById('quick') || document.getElementById('add-member');
  if (form) {
    const input = form.querySelector('#quick-q');
    const list = form.querySelector('#quick-results');
    let rows = [], sel = -1, timer;
    const show = () => {
      list.hidden = !rows.length;
      list.innerHTML = rows.map((m, i) => `<li data-i="${i}" class="${i === sel ? 'sel' : ''}">${m.photo ? `<img class="avatar sm" src="${esc(m.photo)}" alt="">` : '<span class="avatar sm ph"></span>'}
        <span class="grow">${esc(m.name)}<small>${esc(m.plan || '')} · ${esc(m.status)}</small></span></li>`).join('');
    };
    const choose = async (m) => {
      rows = []; show(); input.value = '';
      try {
        if (form.id === 'quick') {
          const r = await api(`/desk/checkin/${m.id}`);
          toast(r.level === 'deny' ? `${m.name} was NOT checked in: see their profile.` : r.repeat ? `${m.name} was already checked in.` : `${m.name} checked in.`, { err: r.level === 'deny' });
        } else {
          const r = await api(`/desk/classes/session/${form.dataset.session}/add`, { member_id: m.id });
          toast(r.status === 'waitlist' ? 'Added to the waitlist.' : 'Booked in.');
          setTimeout(() => location.reload(), 600);
        }
      } catch (e) { toast(e.message, { err: true }); }
    };
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const q = input.value.trim();
        if (q.length < 2) { rows = []; return show(); }
        rows = await fetch(`/desk/search?q=${encodeURIComponent(q)}`, { headers: { Accept: 'application/json' } }).then(r => r.json()).catch(() => []);
        sel = rows.length ? 0 : -1; show();
      }, 150);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { sel = Math.min(rows.length - 1, sel + 1); show(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); show(); e.preventDefault(); }
      else if (e.key === 'Escape') { rows = []; show(); }
    });
    form.addEventListener('submit', (e) => { e.preventDefault(); if (rows[sel]) choose(rows[sel]); });
    list.addEventListener('click', (e) => { const li = e.target.closest('li'); if (li) choose(rows[li.dataset.i]); });
    document.addEventListener('click', (e) => { if (!form.contains(e.target)) { rows = []; show(); } });
  }

  // Live check-ins on Today.
  const feed = document.getElementById('checkins');
  if (feed && window.EventSource) {
    let audio;
    const beep = (freq) => {
      try {
        audio = audio || new AudioContext();
        const o = audio.createOscillator(), g = audio.createGain();
        o.frequency.value = freq; o.connect(g); g.connect(audio.destination);
        g.gain.setValueAtTime(0.15, audio.currentTime); g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.5);
        o.start(); o.stop(audio.currentTime + 0.5);
      } catch { /* sound is optional */ }
    };
    const es = new EventSource('/desk/stream');
    es.addEventListener('checkin', (ev) => {
      const c = JSON.parse(ev.data);
      feed.querySelector('.empty')?.remove();
      const li = document.createElement('li');
      li.className = `ci ${c.level} new`;
      const med = c.medical ? '<span class="med" title="Has medical notes">✚</span>' : '';
      li.innerHTML = `<a href="/desk/members/${c.memberId}">${c.photo ? `<img class="avatar" src="${esc(c.photo)}" alt="">` : `<span class="avatar ph">${esc(c.name.split(' ').map(w => w[0]).join('').slice(0, 2))}</span>`}</a>
        <div class="grow"><a href="/desk/members/${c.memberId}" class="ci-name">${esc(c.name)}</a> ${med}${c.reason ? `<div class="ci-reason">${esc(c.reason)}</div>` : ''}</div>
        <span class="muted small">${esc(c.at)}</span>`;
      feed.prepend(li);
      if (c.level !== 'deny') { const t = document.getElementById('stat-today'); if (t) t.textContent = Number(t.textContent) + 1; const n = document.getElementById('stat-in'); if (n) n.textContent = Number(n.textContent) + 1; }
      if (c.level !== 'ok') { beep(c.level === 'deny' ? 300 : 520); toast(`${c.name}: ${c.reason}`, { err: c.level === 'deny', ms: 7000 }); }
    });
  }
})();
