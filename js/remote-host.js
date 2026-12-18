// Lato PC del telecomando.
// Due canali: WebRTC tramite PeerJS (telefono o altro dispositivo) e
// BroadcastChannel (pannello di controllo in un'altra finestra dello stesso browser).

import { tr } from './i18n.js';

const ID_KEY = 'tp.remote.id';
export const CHANNEL = 'teleprompter-remote';

export function peerOptions() {
  // Per usare un server PeerJS proprio: localStorage['tp.peerServer'] = '{"host":"…","port":443,"path":"/","secure":true}'
  try { return JSON.parse(localStorage.getItem('tp.peerServer') || 'null') || {}; } catch { return {}; }
}

function loadPeerLib() {
  if (window.Peer) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = new URL('../vendor/peerjs.min.js', import.meta.url).href;
    s.onload = resolve;
    s.onerror = () => reject(new Error(tr('Libreria del telecomando non caricata')));
    document.head.append(s);
  });
}

export class RemoteHost {
  constructor({ onCommand, getState, getScript, onStatus }) {
    this.onCommand = onCommand;
    this.getState = getState;
    this.getScript = getScript || (() => null);
    this.onStatus = onStatus || (() => {});
    this.conns = new Set();
    this.status = 'off';
    this.id = localStorage.getItem(ID_KEY);
    if (!this.id) this.newId();
    this.bc = new BroadcastChannel(CHANNEL);
    this.bc.onmessage = e => this._message(e.data, m => this.bc.postMessage(m));
  }

  newId() {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    this.id = 'tp-' + [...bytes].map(b => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');
    localStorage.setItem(ID_KEY, this.id);
  }

  get url() { return new URL('remote.html', location.href).href.split('#')[0] + '#' + this.id; }
  get count() { return [...this.conns].filter(c => c.open).length; }

  async start() {
    if (this.peer && !this.peer.destroyed) return;
    this._set('connecting');
    try {
      await loadPeerLib();
    } catch (err) { this._set('error', err.message); return; }
    const peer = this.peer = new window.Peer(this.id, peerOptions());
    peer.on('open', () => this._set('ready'));
    peer.on('connection', conn => {
      this.conns.add(conn);
      conn.on('open', () => { conn.send({ t: 'state', ...this.getState() }); conn.send({ t: 'script', script: this.getScript() }); this._set('ready'); });
      conn.on('data', data => this._message(data, m => conn.open && conn.send(m)));
      const gone = () => { this.conns.delete(conn); this._set(this.status); };
      conn.on('close', gone);
      conn.on('error', gone);
    });
    peer.on('disconnected', () => {
      if (peer.destroyed) return;
      this._set('connecting');
      clearTimeout(this._retry);
      this._retry = setTimeout(() => { if (!peer.destroyed && peer.disconnected) peer.reconnect(); }, 2000);
    });
    peer.on('error', err => {
      if (err.type === 'unavailable-id') {
        // l'app è aperta in un'altra scheda con lo stesso codice
        this._set('error', tr('Il telecomando è già attivo in un’altra scheda di questo browser.'));
      } else if (['network', 'server-error', 'socket-error', 'socket-closed'].includes(err.type)) {
        this._set('error', tr('Servizio di collegamento non raggiungibile: controlla la connessione a Internet.'));
        clearTimeout(this._retry);
        this._retry = setTimeout(() => { if (this.peer === peer) { this.stop(true); this.start(); } }, 8000);
      }
    });
  }

  stop(keepStatus) {
    clearTimeout(this._retry);
    this.conns.forEach(c => { try { c.close(); } catch { /* già chiusa */ } });
    this.conns.clear();
    if (this.peer) { try { this.peer.destroy(); } catch { /* già distrutto */ } this.peer = null; }
    if (!keepStatus) this._set('off');
  }

  broadcast(state) {
    const msg = { t: 'state', ...state };
    for (const c of this.conns) if (c.open) { try { c.send(msg); } catch { /* connessione caduta */ } }
    this.bc.postMessage(msg);
  }

  // Il testo va solo ai telecomandi collegati: direttamente dal PC, senza passare da server.
  broadcastScript() {
    const msg = { t: 'script', script: this.getScript() };
    for (const c of this.conns) if (c.open) { try { c.send(msg); } catch { /* connessione caduta */ } }
    this.bc.postMessage(msg);
  }

  _message(data, reply) {
    if (!data || typeof data !== 'object') return;
    if (data.t === 'hello') { reply({ t: 'state', ...this.getState() }); reply({ t: 'script', script: this.getScript() }); }
    else if (data.t === 'cmd' && typeof data.a === 'string') {
      const v = typeof data.v === 'number' && isFinite(data.v) ? data.v : undefined;
      this.onCommand(data.a, v);
    }
  }

  _set(status, detail) {
    this.status = status;
    this.detail = detail || '';
    this.onStatus(status, this.detail, this.count);
  }
}
