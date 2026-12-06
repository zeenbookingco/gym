// Member photos from the tablet's camera (or a file), signature-free; and the gym logo upload in Settings.
(function () {
  const { toast, shrink } = window.zg;
  let stream = null;
  const stop = () => { if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } };
  const open = async (video) => {
    stop();
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 1280 } }, audio: false });
    video.srcObject = stream; video.hidden = false;
    await video.play();
  };

  // New-member form: preview inline, store the photo in a hidden field.
  document.querySelectorAll('[data-photo-capture]').forEach(box => {
    const video = box.querySelector('video'), img = box.querySelector('img'), out = box.querySelector('[data-out]');
    const start = box.querySelector('[data-start]'), snap = box.querySelector('[data-snap]'), file = box.querySelector('[data-file]');
    const empty = box.querySelector('.pc-empty');
    if (!video || !out) return;
    const set = (url) => { out.value = url; img.src = url; img.hidden = false; video.hidden = true; if (empty) empty.hidden = true; };
    start?.addEventListener('click', async () => {
      try { await open(video); img.hidden = true; if (empty) empty.hidden = true; snap.hidden = false; start.textContent = 'Restart camera'; }
      catch { toast('The camera couldn’t open. Allow camera access, or use Upload.', { err: true }); }
    });
    snap?.addEventListener('click', async () => { set(await shrink(video, 700, { square: true })); stop(); snap.hidden = true; start.textContent = 'Retake'; });
    file?.addEventListener('change', async () => { if (file.files[0]) { try { set(await shrink(file.files[0], 700, { square: true })); } catch (e) { toast(e.message, { err: true }); } } });
  });

  // Member profile: retake in a pop-up and save straight away.
  document.querySelectorAll('[data-retake]').forEach(btn => btn.addEventListener('click', () => {
    const box = btn.closest('[data-member]');
    const modal = document.createElement('div');
    modal.className = 'photo-modal';
    modal.innerHTML = `<div class="inner"><video playsinline muted></video><div class="row"><button class="btn big" data-take>Take photo</button>
      <label class="btn ghost file-btn">Upload<input type="file" accept="image/*" hidden></label><button class="btn ghost" data-cancel>Cancel</button></div></div>`;
    document.body.appendChild(modal);
    const video = modal.querySelector('video');
    const close = () => { stop(); modal.remove(); };
    const save = async (dataUrl) => {
      try {
        const r = await window.zg.api(`/desk/members/${box.dataset.member}/photo`, { photo: dataUrl });
        const old = box.querySelector('.avatar');
        const img = document.createElement('img'); img.className = 'avatar xxl'; img.src = r.url; img.alt = '';
        old.replaceWith(img); btn.textContent = 'Retake photo'; toast('Photo saved.');
      } catch (e) { toast(e.message, { err: true }); }
      close();
    };
    open(video).catch(() => toast('The camera couldn’t open. Use Upload instead.', { err: true }));
    modal.querySelector('[data-take]').onclick = async () => { if (stream) save(await shrink(video, 700, { square: true })); };
    modal.querySelector('input').onchange = async (e) => { if (e.target.files[0]) save(await shrink(e.target.files[0], 700, { square: true })); };
    modal.querySelector('[data-cancel]').onclick = close;
  }));

  // Settings: gym logo (PNG kept so transparent logos stay transparent).
  document.querySelectorAll('[data-logo]').forEach(box => {
    const file = box.querySelector('[data-logo-file]'), out = box.querySelector('[data-logo-out]');
    file.addEventListener('change', async () => {
      if (!file.files[0]) return;
      const url = await shrink(file.files[0], 512, { png: file.files[0].type === 'image/png' });
      out.value = url;
      let prev = box.querySelector('.logo-preview');
      if (!prev) { prev = document.createElement('img'); prev.className = 'logo-preview'; box.querySelector('.mark')?.replaceWith(prev); }
      prev.src = url;
      toast('Logo ready. Press “Save settings”.');
    });
  });
})();
