// Scorrimento a voce: ascolta chi legge e porta il testo alla parola raggiunta.
// Usa il riconoscimento vocale del browser (Edge e Chrome); richiede Internet,
// perché in questi browser l'audio viene interpretato dal servizio del produttore.
import { tokenize } from './render.js';

const Recognition = globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;
export const voiceSupported = !!Recognition;

function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

export function similar(a, b) {
  if (a === b) return true;
  const n = Math.min(a.length, b.length);
  if (n < 5) return false;
  return lev(a, b, 2) <= (n >= 8 ? 2 : 1);
}

export class VoiceFollower {
  constructor({ onAdvance, onStatus } = {}) {
    this.onAdvance = onAdvance || (() => {});
    this.onStatus = onStatus || (() => {});
    this.tokens = [];
    this.pos = 0;
    this.misses = 0;
    this.listening = false;
    this.tail = [];
    this.soft = [];
    this.lang = 'it';
  }

  setTokens(tokens) {
    this.tokens = tokens.map(x => x.t);
    this.soft = tokens.map(x => !!x.soft);
    this.pos = Math.min(this.pos, this.tokens.length);
  }
  resync(pos) { this.pos = Math.max(0, Math.min(pos, this.tokens.length)); this.misses = 0; this.tail = []; }

  // Confronta le parole sentite con il testo a partire da j. I gettoni «soft» del testo
  // (numeri, sigle) si possono saltare senza penalità. Restituisce la posizione dopo l'ultima
  // parola abbinata, oppure -1.
  _align(seq, j, limit, allowed) {
    const T = this.tokens, soft = this.soft;
    let p = j, bad = 0;
    for (let x = 0; x < seq.length; x++) {
      let skipped = 0;
      while (p < limit && !similar(T[p], seq[x]) && soft[p] && skipped < 6) { p++; skipped++; }
      if (p >= limit) return -1;
      if (!similar(T[p], seq[x])) { if (++bad > allowed) return -1; }
      p++;
    }
    return p;
  }

  // Riceve ciò che è stato capito finora e sposta il segnaposto. Restituisce true se è avanzato.
  feed(transcript) {
    const heard = [...this.tail, ...tokenize(transcript, this.lang)].slice(-8);
    const T = this.tokens;
    if (!heard.length || this.pos >= T.length) return false;
    const before = this.pos;
    const span = this.misses > 6 ? 160 : 45; // se ci si è persi, si cerca più lontano
    const from = Math.max(0, this.pos - 3), to = Math.min(T.length, this.pos + span);
    let found = -1;
    for (let k = Math.min(4, heard.length); k >= 2 && found < 0; k--) {
      const seq = heard.slice(-k);
      if (k === 2 && seq.join('').length < 7) break; // due parole brevi («di che») non bastano
      for (let j = from; j < to; j++) {
        if (!similar(T[j], seq[0])) continue; // l'aggancio parte sempre da una parola abbinata
        const end = this._align(seq, j, to, k >= 4 ? 1 : 0);
        if (end > 0) { found = end; break; }
      }
    }
    if (found < 0) {
      // avanzamento di una parola: l'ultima sentita è proprio la prossima attesa
      const last = heard[heard.length - 1];
      if (last.length >= 4) {
        let j = this.pos, seen = 0;
        while (j < T.length && seen < 2) {
          if (T[j] === last) { found = j + 1; break; }
          if (!this.soft[j]) seen++;
          j++;
        }
      }
    }
    if (found > this.pos) { this.pos = found; this.misses = 0; } else this.misses++;
    if (this.pos !== before) { this.onAdvance(this.pos); return true; }
    return false;
  }

  start(lang) {
    if (!Recognition) { this.onStatus('unsupported'); return false; }
    this.stop(true);
    this.wanted = true;
    this.lang = lang;
    this._begin();
    return true;
  }

  _begin() {
    const rec = this.rec = new Recognition();
    rec.lang = this.lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onstart = () => { this.listening = true; this.onStatus('listening'); };
    rec.onresult = e => {
      let text = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        text += ' ' + r[0].transcript;
        if (r.isFinal) { this.feed(text); this.tail = tokenize(text, this.lang).slice(-3); text = ''; }
      }
      if (text.trim()) this.feed(text);
      this.onStatus('heard', (e.results[e.results.length - 1][0].transcript || '').trim().split(/\s+/).slice(-5).join(' '));
    };
    rec.onerror = e => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { this.wanted = false; this.onStatus('denied'); }
      else if (e.error === 'network') { this.wanted = false; this.onStatus('network'); }
      else if (e.error === 'audio-capture') { this.wanted = false; this.onStatus('nomic'); }
      // «no-speech» e «aborted» sono normali: si riparte in onend
    };
    rec.onend = () => {
      this.listening = false;
      // il browser chiude l'ascolto dopo un silenzio: lo si riapre finché serve
      if (this.wanted && this.rec === rec) setTimeout(() => { if (this.wanted && this.rec === rec) this._begin(); }, 250);
      else this.onStatus('stopped');
    };
    try { rec.start(); } catch { /* già avviato */ }
  }

  stop(quiet) {
    this.wanted = false;
    const rec = this.rec;
    this.rec = null;
    if (rec) { rec.onend = null; try { rec.abort(); } catch { /* già fermo */ } }
    this.listening = false;
    if (!quiet) this.onStatus('stopped');
  }
}

// «Parlo, scorre»: misura soltanto il volume del microfono, senza riconoscere le parole.
// Non usa Internet e l'audio non lascia il PC.
export class VoiceGate {
  constructor() { this.level = 0; this.floor = 0.004; this.lastVoice = -1e9; }

  async start(deviceId) {
    this.stop();
    const pending = this.pending = {};
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: deviceId ? { ideal: deviceId } : undefined, echoCancellation: false, noiseSuppression: true, autoGainControl: false }
    });
    if (this.pending !== pending) { stream.getTracks().forEach(t => t.stop()); return; } // fermato nel frattempo
    this.stream = stream;
    this.ctx = new AudioContext();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.ctx.createMediaStreamSource(stream).connect(this.analyser);
    this.buf = new Float32Array(this.analyser.fftSize);
    this.lastVoice = -1e9;
  }

  // true mentre si parla (e per mezzo secondo dopo, così le pause tra le parole non fermano il testo)
  poll(now, sens = 5) {
    if (!this.analyser) return false;
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (let i = 0; i < this.buf.length; i++) sum += this.buf[i] * this.buf[i];
    const rms = this.level = Math.sqrt(sum / this.buf.length);
    const threshold = Math.max(0.06 * 10 ** (-(sens - 1) / 4.5), this.floor * 2.5);
    const loud = rms > threshold;
    if (loud) this.lastVoice = now;
    else this.floor += (rms - this.floor) * 0.05; // il rumore di fondo si misura solo nei silenzi
    return now - this.lastVoice < 550;
  }

  stop() {
    this.pending = null;
    this.stream?.getTracks().forEach(t => t.stop());
    this.ctx?.close().catch(() => {});
    this.stream = this.ctx = this.analyser = null;
  }
}
