// Pagina del telecomando (telefono, tablet o seconda finestra).
import { CHANNEL, peerOptions } from './remote-host.js';
import { initLang, tr, translateDom } from './i18n.js';

await initLang();
translateDom(document.body);
document.title = tr('Gobbo · Telecomando');

const $ = s => document.querySelector(s);
const target = decodeURIComponent(location.hash.slice(1)).trim();
let send = () => {};
let state = null;
let lastSeen = 0;

function fmt(sec) {
  if (sec == null || !isFinite(sec)) return '−:−−';
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

function setStatus(kind, text) {
  $('#status').className = kind;
  $('#statusText').textContent = tr(text);
  document.body.classList.toggle('off', kind !== 'on');
}

function render(st) {
  state = st;
  lastSeen = Date.now();
  $('#title').textContent = st.active ? (st.title || tr('Senza titolo')) : tr('Prompter chiuso');
  $('#elapsed').textContent = fmt(st.elapsed);
  $('#remaining').textContent = st.remaining == null ? '' : '−' + fmt(st.remaining);
  $('#bar i').style.width = (st.progress * 100).toFixed(1) + '%';
  $('#speedVal').textContent = st.speed;
  const play = $('#play');
  play.classList.toggle('playing', st.playing);
  play.textContent = tr(st.playing ? '❚❚ Pausa' : st.active ? '▶ Avvia' : '▶ Apri e avvia');
  $('#voiceBtn').classList.toggle('on', !!st.voice);
  $('#recBtn').classList.toggle('on', !!st.recording);
  $('#recLabel').textContent = tr(st.recording ? '■ Ferma' : '● Registra');
  $('#recTime').textContent = st.recording ? fmt(st.recElapsed) : tr('audio o video');
  place();
}

/* ---------- Testo che scorre ---------- */
let tops = [];
function renderScript(sc) {
  const box = $('#script');
  box.replaceChildren();
  $('#padHint').hidden = !!sc;
  $('#marker').hidden = !sc;
  if (sc) {
    for (const b of sc.blocks) {
      const p = document.createElement('p');
      p.textContent = b.t;
      if (b.h) p.className = 'h';
      if (b.s != null) { p.dataset.s = b.s; p.style.setProperty('--c', sc.colors?.[b.s] || '#ffb000'); }
      box.append(p);
    }
  }
  measure();
}
function measure() {
  const box = $('#script');
  tops = [...box.children].map(p => p.offsetTop);
  tops.push(box.offsetHeight);
  place();
}
function place() {
  const a = state?.a;
  if (!a || tops.length < 2) return;
  const top = tops[a[0]] ?? 0, next = tops[a[0] + 1] ?? top;
  const y = top + a[1] * (next - top);
  $('#script').style.transform = `translateY(${($('#pad').clientHeight * 0.3 - y).toFixed(1)}px)`;
}
new ResizeObserver(measure).observe($('#pad'));
$('#marker').hidden = true;

function onMessage(d) {
  if (d?.t === 'state') render(d);
  else if (d?.t === 'script') renderScript(d.script);
}

const cmd = (a, v) => send({ t: 'cmd', a, v });

/* ---------- Comandi ---------- */
for (const btn of document.querySelectorAll('[data-a]')) {
  const a = btn.dataset.a;
  if (!('hold' in btn.dataset)) { btn.addEventListener('click', () => { cmd(a); navigator.vibrate?.(8); }); continue; }
  // pressione prolungata = ripetizione
  let timer, interval;
  const stop = () => { clearTimeout(timer); clearInterval(interval); };
  btn.addEventListener('pointerdown', e => {
    e.preventDefault();
    cmd(a); navigator.vibrate?.(8);
    stop();
    timer = setTimeout(() => { interval = setInterval(() => cmd(a), 110); }, 380);
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) btn.addEventListener(ev, stop);
  btn.addEventListener('contextmenu', e => e.preventDefault());
}

// barra di avanzamento: tocco o trascinamento per spostarsi
const bar = $('#bar');
const seek = e => {
  const r = bar.getBoundingClientRect();
  cmd('seekRatio', Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
};
bar.addEventListener('pointerdown', e => { bar.setPointerCapture(e.pointerId); seek(e); });
bar.addEventListener('pointermove', e => { if (e.buttons || e.pointerType === 'touch') seek(e); });

// tappetino: scorrimento manuale
const pad = $('#pad');
let padY = null, padAcc = 0, padTimer = null;
pad.addEventListener('pointerdown', e => { pad.setPointerCapture(e.pointerId); padY = e.clientY; pad.classList.add('active'); });
pad.addEventListener('pointermove', e => {
  if (padY == null) return;
  padAcc += (padY - e.clientY) * 3;
  padY = e.clientY;
  padTimer ??= setTimeout(() => { cmd('scrollBy', Math.round(padAcc)); padAcc = 0; padTimer = null; }, 40);
});
for (const ev of ['pointerup', 'pointercancel']) pad.addEventListener(ev, () => { padY = null; pad.classList.remove('active'); });

/* ---------- Collegamento ---------- */
if (!target) {
  $('#gate').hidden = false;
  $('#gateForm').addEventListener('submit', e => {
    e.preventDefault();
    const code = $('#code').value.trim().split('#').pop();
    if (code) { location.hash = code; location.reload(); }
  });
} else if (target === 'local') {
  const bc = new BroadcastChannel(CHANNEL);
  send = m => bc.postMessage(m);
  bc.onmessage = e => { onMessage(e.data); if (e.data?.t === 'state') setStatus('on', 'Collegato'); };
  const hello = () => bc.postMessage({ t: 'hello' });
  hello();
  setInterval(() => {
    if (Date.now() - lastSeen > 4000) { setStatus('', 'In attesa di Gobbo…'); hello(); }
    else if (!state?.playing) hello();
  }, 2000);
  setStatus('', 'In attesa di Gobbo…');
} else {
  connectPeer();
}

async function connectPeer() {
  await new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = new URL('../vendor/peerjs.min.js', import.meta.url).href;
    s.onload = resolve; s.onerror = reject;
    document.head.append(s);
  }).catch(() => setStatus('err', 'Errore di caricamento'));
  if (!window.Peer) return;
  let peer, conn, retry;
  const again = (ms = 2500) => { clearTimeout(retry); retry = setTimeout(start, ms); };
  function start() {
    try { peer?.destroy(); } catch { /* già chiuso */ }
    setStatus('', 'Collegamento…');
    peer = new window.Peer(peerOptions());
    peer.on('open', () => {
      conn = peer.connect(target, { reliable: true });
      const timeout = setTimeout(() => { if (!conn.open) { setStatus('err', 'PC non raggiungibile'); again(); } }, 9000);
      conn.on('open', () => {
        clearTimeout(timeout);
        setStatus('on', 'Collegato');
        send = m => { if (conn.open) conn.send(m); };
        conn.send({ t: 'hello' });
      });
      conn.on('data', onMessage);
      conn.on('close', () => { setStatus('err', 'Collegamento perso'); again(1500); });
      conn.on('error', () => { setStatus('err', 'Errore di collegamento'); again(); });
    });
    peer.on('error', err => {
      setStatus('err', err.type === 'peer-unavailable' ? 'Gobbo non è aperto sul PC o il telecomando è spento' : 'Servizio non raggiungibile');
      again(4000);
    });
    peer.on('disconnected', () => { if (!conn?.open) again(); });
  }
  start();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !conn?.open) again(100);
  });
}

// tiene acceso lo schermo del telefono
async function wake() {
  try { await navigator.wakeLock?.request('screen'); } catch { /* non concesso */ }
}
wake();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake(); });
