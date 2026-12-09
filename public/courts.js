// Courts: naming the players (2 for singles, 4 for doubles, with member lookup), tap-to-book on the desk day sheet,
// and keeping the court list in step with the sport on the desk booking form.
(function () {
  const esc = (s) => window.zg.esc(s);

  // ---------- players ----------
  const box = document.querySelector('[data-players]');
  if (box) {
    const form = box.closest('form');
    const search = box.dataset.search;
    const kept = (window.COURT_PREFILL || []).slice();
    const values = []; // [{ id, name, fixed, note }]
    kept.forEach((p, i) => { values[i] = { id: p.memberId, name: p.name, fixed: p.fixed }; });

    const count = () => (form.querySelector('input[name=format]:checked')?.value === 'singles' ? 2 : 4);
    const draw = () => {
      const n = count();
      box.innerHTML = Array.from({ length: n }, (_, i) => {
        const v = values[i] || {};
        const label = i === 0 ? 'Player 1 (booking)' : `Player ${i + 1}`;
        if (v.fixed) return `<div class="player"><span class="pl-label">${label}</span><div class="pl-chip me">${esc(v.name)} (you)</div></div>`;
        return `<div class="player" data-i="${i}"><label class="pl-label" for="pl${i}">${label}</label>
          <div class="pl-field"><input id="pl${i}" name="p${i}_name" value="${esc(v.name || '')}" autocomplete="off" placeholder="${search ? 'Name' : 'Name or member code'}" required>
          <input type="hidden" name="p${i}_id" value="${v.id || ''}">
          ${v.id ? '<span class="pl-tag ok">Member</span>' : v.name ? '<span class="pl-tag">Guest</span>' : ''}
          <ul class="pl-results" hidden></ul></div>${v.note ? `<div class="small muted">${esc(v.note)}</div>` : ''}</div>`;
      }).join('');
    };
    form.querySelectorAll('input[name=format]').forEach(r => r.addEventListener('change', draw));
    draw();

    let timer;
    box.addEventListener('input', (e) => {
      const row = e.target.closest('.player'); if (!row || e.target.type === 'hidden') return;
      const i = Number(row.dataset.i);
      values[i] = { name: e.target.value };
      row.querySelector('input[type=hidden]').value = '';
      const tag = row.querySelector('.pl-tag'); if (tag) tag.remove();
      const list = row.querySelector('.pl-results');
      clearTimeout(timer);
      if (!search || e.target.value.trim().length < 2) { list.hidden = true; return; }
      timer = setTimeout(async () => {
        const r = await fetch(`${search}?q=${encodeURIComponent(e.target.value.trim())}`, { headers: { Accept: 'application/json' } });
        const rows = r.ok ? await r.json() : [];
        const taken = values.map(v => v && v.id).filter(Boolean);
        const shown = rows.filter(x => !taken.includes(x.id));
        list.innerHTML = shown.map(x => `<li><button type="button" data-id="${x.id}" data-name="${esc(x.name)}" data-note="${esc(x.note || '')}">${esc(x.name)}${x.note ? `<span>${esc(x.note)}</span>` : ''}</button></li>`).join('')
          + `<li><button type="button" class="guest">Add “${esc(e.target.value.trim())}” as a guest</button></li>`;
        list.hidden = false;
      }, 200);
    });
    box.addEventListener('click', (e) => {
      const b = e.target.closest('.pl-results button'); if (!b) return;
      const row = b.closest('.player'); const i = Number(row.dataset.i);
      if (b.classList.contains('guest')) values[i] = { name: row.querySelector('input[name$=_name]').value.trim() };
      else values[i] = { id: Number(b.dataset.id), name: b.dataset.name, note: b.dataset.note };
      draw();
      const next = box.querySelector(`.player[data-i="${i + 1}"] input`); if (next) next.focus();
    });
    document.addEventListener('click', (e) => { if (!e.target.closest('.pl-field')) box.querySelectorAll('.pl-results').forEach(l => { l.hidden = true; }); });
  }

  // ---------- desk booking form: sport decides which courts / halves are offered ----------
  const sportSel = document.querySelector('[data-sport]'), spotSel = document.querySelector('[data-spot]');
  if (sportSel && spotSel) {
    const fit = () => {
      const sport = sportSel.value;
      let firstOk = null;
      for (const o of spotSel.options) {
        const kind = o.dataset.kind, half = Number(o.dataset.half);
        const ok = sport === 'tennis' ? (half === 0 && kind !== 'pickleball') : (kind === 'pickleball' ? half === 0 : kind === 'both' ? half > 0 : false);
        o.hidden = !ok; o.disabled = !ok;
        if (ok && !firstOk) firstOk = o;
      }
      if (spotSel.selectedOptions[0]?.disabled && firstOk) firstOk.selected = true;
    };
    sportSel.addEventListener('change', fit); fit();
  }

  // ---------- day sheet: tap an empty spot to book it ----------
  const sheet = document.querySelector('.court-sheet');
  if (sheet) {
    const open = Number(sheet.dataset.open), px = Number(sheet.dataset.px), step = Number(sheet.dataset.step);
    sheet.addEventListener('click', (e) => {
      const col = e.target.closest('.cs-col'); if (!col || e.target.closest('.cs-b')) return;
      const r = col.getBoundingClientRect();
      const m = open + Math.floor((e.clientY - r.top) / px / step) * step;
      const time = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      const kind = col.dataset.kind;
      // Split courts: left half = pickleball A, right half = B. Tennis can be chosen on the form.
      const half = kind === 'both' ? (e.clientX - r.left < r.width / 2 ? 1 : 2) : 0;
      const sport = kind === 'pickleball' || half ? 'pickleball' : 'tennis';
      location.href = `/desk/courts/book?${new URLSearchParams({ date: sheet.dataset.day, time, court: col.dataset.court, half, sport })}`;
    });
  }
})();
