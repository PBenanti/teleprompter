// Service worker: rende l'app utilizzabile senza connessione e la tiene aggiornata.
// I file vengono serviti dalla cache; a ogni avvio (e poi periodicamente) la pagina
// chiede un controllo: se sul server qualcosa è cambiato, tutti i file vengono
// riscaricati insieme e la pagina viene avvisata, così non si mescolano versioni.
const CACHE = 'gobbo-v12';
const SHELL = [
  './', 'index.html', 'remote.html', 'output.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/util.js', 'js/store.js', 'js/settings.js', 'js/importers.js', 'js/prompter.js',
  'js/remote-host.js', 'js/remote.js', 'js/render.js', 'js/view.js', 'js/voice.js', 'js/recorder.js', 'js/mixer.js', 'js/panels.js', 'js/sync.js', 'js/numbers.js', 'js/pcm-worklet.js', 'js/i18n.js', 'js/pace.js', 'js/gamepad.js', 'js/docx-export.js',
  'js/lang/it.js', 'js/lang/en.js', 'js/lang/fr.js', 'js/lang/es.js', 'js/lang/de.js',
  'vendor/qrcode.js', 'vendor/mammoth.browser.min.js', 'vendor/jszip.min.js', 'vendor/peerjs.min.js',
  'vendor/pdf.min.mjs', 'vendor/pdf.worker.min.mjs',
  'icons/icon.svg', 'icons/icon-rounded.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'icons/icon-maskable-192.png', 'icons/icon-maskable-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async cache => {
    const cached = await cache.match(e.request, { ignoreSearch: true });
    if (cached) return cached;
    const res = await fetch(e.request);
    if (res.ok) cache.put(e.request, res.clone());
    return res;
  }));
});

// «impronta» di una risposta: cambia quando il file sul server cambia
const sig = r => r.headers.get('etag') || `${r.headers.get('last-modified')}|${r.headers.get('content-length')}`;

async function check() {
  const cache = await caches.open(CACHE);
  const fresh = [];
  let changed = false;
  for (const url of SHELL) {
    // «no-cache» obbliga a chiedere conferma al server: se il file è invariato la risposta è leggera
    const res = await fetch(new Request(url, { cache: 'no-cache' }));
    if (!res.ok) throw new Error(url + ' ' + res.status);
    const old = await cache.match(url);
    if (!old || sig(old) !== sig(res)) changed = true;
    fresh.push([url, res]);
  }
  if (changed) await Promise.all(fresh.map(([url, res]) => cache.put(url, res)));
  return changed;
}

let running = null;
self.addEventListener('message', e => {
  if (e.data !== 'check') return;
  e.waitUntil((async () => {
    let reply;
    try {
      running ??= check().finally(() => { running = null; });
      reply = { type: 'checked', changed: await running };
    } catch (err) {
      reply = { type: 'checked', error: String(err.message || err) };
    }
    const clients = await self.clients.matchAll({ type: 'window' });
    if (reply.changed) clients.forEach(c => c.postMessage({ type: 'updated' }));
    e.source?.postMessage(reply);
  })());
});
