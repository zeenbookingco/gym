// Staff schedule editing: tap an empty spot to add a shift for that person and day, or a shift to change it.
(function () {
  const dlg = document.getElementById('shift-dialog');
  if (!dlg) return;
  const f = dlg.querySelector('form');
  const del = f.querySelector('[data-delete]');
  const open = (v) => {
    f.id.value = v.id || '';
    f.user_id.value = v.user_id; f.date.value = v.date;
    if (v.start_hm) { f.start_hm.value = v.start_hm; f.end_hm.value = v.end_hm; }
    f.label.value = v.label || ''; f.note.value = v.note || '';
    dlg.querySelector('[data-title]').textContent = v.id ? 'Change shift' : 'Add shift';
    del.hidden = !v.id;
    dlg.showModal();
  };
  document.querySelector('.sg')?.addEventListener('click', (e) => {
    const s = e.target.closest('.shift[data-shift]');
    if (s) return open(JSON.parse(s.dataset.shift));
    const td = e.target.closest('td[data-add]');
    if (td) open({ user_id: td.dataset.user, date: td.dataset.date });
  });
  dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());
  del.addEventListener('click', (e) => { if (!confirm('Delete this shift?')) e.preventDefault(); });
})();
