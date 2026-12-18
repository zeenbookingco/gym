// Kiosk: reads member codes three ways and shows the greeting.
//  1. USB/Bluetooth barcode scanners "type" the code and press Enter: captured from anywhere on the page.
//  2. The tablet camera: the browser's BarcodeDetector where it exists (Android/Chrome), otherwise jsQR.
//  3. Typing the code printed under the barcode.
(function () {
  const $ = (id) => document.getElementById(id);
  const { esc } = window.zg;
  const tz = $('kiosk').dataset.tz;
  const idle = $('k-idle'), result = $('k-result'), sleep = $('k-sleep');
  const AWAKE_MS = 45_000; // back to the black screen after this long with no scan
  const SHOW_MS = 4500;
  let busy = false, lastCode = '', lastAt = 0, hideTimer, awakeTimer;

  // ---------- clock and info ----------
  const clock = () => {
    const now = new Date();
    $('k-clock').textContent = now.toLocaleTimeString('en-CA', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).formatToParts(now).map(p => [p.type, p.value]));
    $('k-time').textContent = `${parts.hour}:${parts.minute}`;
    $('k-ampm').textContent = (parts.dayPeriod || '').toUpperCase();
    $('k-date').textContent = now.toLocaleDateString('en-CA', { timeZone: tz, weekday: 'long', month: 'long', day: 'numeric' });
  };
  const info = (d) => {
    $('k-ann').innerHTML = (d.announcements || []).map(a => `<li>${esc(a)}</li>`).join('');
    $('k-busy').textContent = d.inNow ? `${d.inNow} working out now · ${d.today} today` : '';
  };
  clock(); setInterval(clock, 1000);
  info(window.KIOSK.info);
  setInterval(() => fetch('/kiosk/info').then(r => (r.status === 401 ? location.reload() : r.json())).then(d => d && info(d)).catch(() => {}), 60_000);

  // ---------- sound ----------
  let ac;
  const tone = (notes) => {
    try {
      ac = ac || new AudioContext();
      notes.forEach(([f, at, len]) => {
        const o = ac.createOscillator(), g = ac.createGain();
        o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(ac.destination);
        const t = ac.currentTime + at;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
        o.start(t); o.stop(t + len);
      });
    } catch { /* no sound */ }
  };

  // ---------- result ----------
  function show(r) {
    clearTimeout(hideTimer);
    result.className = `k-result ${r.level}`;
    $('k-photo').innerHTML = r.photo ? `<img src="${esc(r.photo)}" alt="">` : `<span class="ph">${esc((r.first || '?')[0])}</span>`;
    $('k-msg').textContent = r.message;
    $('k-extras').innerHTML = (r.extras || []).map(x => `<li>${esc(x)}</li>`).join('');
    clearTimeout(awakeTimer);
    sleep.hidden = true; idle.hidden = true; result.hidden = false;
    if (r.level === 'ok' || r.level === 'warn') tone([[660, 0, 0.18], [990, 0.12, 0.3]]); else tone([[330, 0, 0.35], [262, 0.25, 0.45]]);
    hideTimer = setTimeout(reset, r.level === 'ok' || r.level === 'warn' ? SHOW_MS : SHOW_MS + 2000);
  }
  // After each check-in the screen goes back to black for the next person.
  function reset() { goSleep(); }
  result.addEventListener('click', reset);

  async function submit(raw) {
    const code = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 4 || busy) return;
    if (code === lastCode && Date.now() - lastAt < 6000) return; // the camera sees the same code many times a second
    lastCode = code; lastAt = Date.now(); busy = true;
    try {
      const r = await fetch('/kiosk/scan', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ code }) });
      const j = await r.json();
      if (r.status === 401) { show({ level: 'unknown', message: j.error }); return; }
      show(j);
    } catch { show({ level: 'unknown', message: 'No connection. Please see the front desk.' }); }
    finally { busy = false; }
  }

  // ---------- 1. keyboard-wedge scanners ----------
  const wedge = $('k-wedge');
  const typeForm = $('k-type'), typeInput = $('k-type-input');
  const focusWedge = () => { if (typeForm.hidden) wedge.focus({ preventScroll: true }); };
  let buf = '', bufAt = 0;
  document.addEventListener('keydown', (e) => {
    if (document.activeElement === typeInput) return;
    const now = Date.now();
    if (now - bufAt > 120) buf = ''; // scanners type fast; slow keys are a person, start over
    bufAt = now;
    if (e.key === 'Enter') {
      // The hidden field holds whatever the scanner typed into it, however fast; the buffer catches keys sent elsewhere.
      const code = wedge.value.trim().length >= 4 ? wedge.value : buf;
      if (code.length >= 4) submit(code);
      buf = ''; wedge.value = ''; e.preventDefault();
    }
    else if (e.key.length === 1) buf += e.key;
  });
  // Some scanners are set up without the Enter at the end: send once the typing stops.
  let wedgeTimer;
  wedge.addEventListener('input', () => {
    clearTimeout(wedgeTimer);
    wedgeTimer = setTimeout(() => { if (wedge.value.trim().length >= 8) { submit(wedge.value); wedge.value = ''; } }, 350);
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('button, input, a, form')) focusWedge(); });
  focusWedge();

  // ---------- 3. typing ----------
  $('k-type-btn').addEventListener('click', () => { typeForm.hidden = !typeForm.hidden; if (!typeForm.hidden) typeInput.focus(); else focusWedge(); });
  typeForm.addEventListener('submit', (e) => { e.preventDefault(); submit(typeInput.value); typeInput.value = ''; typeForm.hidden = true; });

  // ---------- 2. camera ----------
  const wrap = $('k-cam-wrap'), video = $('k-video'), camMsg = $('k-cam-msg');
  let stream = null, detector = null, loop = null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  async function startCam() {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    } catch { camMsg.textContent = 'The camera couldn’t open. Tap “Type my code”, or ask staff to allow the camera for this site.'; camMsg.hidden = false; return; }
    if (sleep.hidden === false) { stopCam(); return; } // went back to sleep while the camera was starting
    video.srcObject = stream; await video.play();
    wrap.hidden = false; camMsg.hidden = true;
    if ('BarcodeDetector' in window) {
      try { const f = await window.BarcodeDetector.getSupportedFormats(); if (f.includes('qr_code')) detector = new window.BarcodeDetector({ formats: f.filter(x => ['qr_code', 'code_128'].includes(x)) }); } catch { detector = null; }
    }
    loop = setInterval(scanFrame, 220);
  }
  function stopCam() {
    clearInterval(loop); loop = null;
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null; wrap.hidden = true; video.srcObject = null;
  }
  async function scanFrame() {
    if (busy || !result.hidden || video.readyState < 2) return;
    try {
      if (detector) {
        const codes = await detector.detect(video);
        if (codes[0]) submit(codes[0].rawValue);
        return;
      }
      // jsQR: look at the middle of the picture, scaled down, which is quick even on older tablets.
      const vw = video.videoWidth, vh = video.videoHeight, side = Math.min(vw, vh) * 0.8;
      canvas.width = canvas.height = 480;
      ctx.drawImage(video, (vw - side) / 2, (vh - side) / 2, side, side, 0, 0, 480, 480);
      const img = ctx.getImageData(0, 0, 480, 480);
      const hit = window.jsQR && window.jsQR(img.data, 480, 480, { inversionAttempts: 'dontInvert' });
      if (hit && hit.data) submit(hit.data);
    } catch { /* keep trying */ }
  }

  // ---------- black screen ⇄ camera ----------

  const armAwake = () => { clearTimeout(awakeTimer); awakeTimer = setTimeout(goSleep, AWAKE_MS); };
  function wake() {
    sleep.hidden = true; result.hidden = true; idle.hidden = false;
    if (!stream) startCam();
    armAwake(); focusWedge();
  }
  function goSleep() {
    clearTimeout(awakeTimer); clearTimeout(hideTimer);
    stopCam();
    typeForm.hidden = true; typeInput.value = ''; camMsg.hidden = true;
    result.hidden = true; idle.hidden = false; sleep.hidden = false;
    focusWedge(); // a plugged-in barcode scanner still works from the black screen
  }
  $('k-wake').addEventListener('click', wake);
  $('k-back').addEventListener('click', goSleep);
  ['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, () => { if (sleep.hidden && result.hidden) armAwake(); }));
  goSleep();

  // Keep the screen on.
  const lock = () => navigator.wakeLock && navigator.wakeLock.request('screen').catch(() => {});
  lock(); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') lock(); });
})();
