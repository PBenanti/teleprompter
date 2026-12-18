// Registrazione durante la lettura: audio in WAV non compresso (o compresso), oppure audio e video dalla webcam.

const pick = list => list.find(t => globalThis.MediaRecorder?.isTypeSupported(t)) || '';

export const recorderSupported = !!(globalThis.MediaRecorder && navigator.mediaDevices?.getUserMedia);
export const wavSupported = !!(globalThis.AudioWorkletNode && globalThis.AudioContext);

// Microfoni collegati. «default» e «communications» sono doppioni che Chrome aggiunge all'elenco.
export async function listMics() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(d => d.kind === 'audioinput' && d.deviceId && !['default', 'communications'].includes(d.deviceId));
  } catch { return []; }
}

// I nomi dei microfoni sono visibili solo dopo aver concesso il permesso: lo si chiede una volta.
export async function ensureMicAccess() {
  const mics = await listMics();
  if (mics.length && mics.every(m => m.label)) return true;
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach(t => t.stop());
    return true;
  } catch { return false; }
}

export const micConstraints = (deviceId, raw, stereo) => ({
  deviceId: deviceId ? { exact: deviceId } : undefined,
  channelCount: { ideal: stereo ? 2 : 1 },
  // per una voce da podcast si lascia il segnale com'è, senza i filtri da videochiamata
  echoCancellation: !raw, noiseSuppression: !raw, autoGainControl: !raw
});

export async function listCams() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(d => d.kind === 'videoinput' && d.deviceId);
  } catch { return []; }
}

export async function ensureCamAccess() {
  const cams = await listCams();
  if (cams.length && cams.every(c => c.label)) return true;
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: true });
    s.getTracks().forEach(t => t.stop());
    return true;
  } catch { return false; }
}

const SIZES = { 720: [1280, 720], 1080: [1920, 1080], max: [3840, 2160] };
export const camConstraints = (deviceId, res, fps) => {
  const [w, h] = SIZES[res] || SIZES[1080];
  return { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: fps || 30 } };
};

const RECOVERABLE = ['OverconstrainedError', 'NotFoundError', 'NotReadableError'];

// Apre microfono e, se richiesto, telecamera in una sola volta (così condividono lo stesso orologio).
// Se un dispositivo scelto non è più collegato si ripiega su quello predefinito e lo si segnala.
export async function openMedia({ mic = '', raw = true, stereo = false, audio = true, video = false, cam = '', res = '1080', fps = 30 } = {}) {
  const tries = [[mic, cam], [mic, ''], ['', cam], ['', '']].filter((t, i, all) => all.findIndex(x => x[0] === t[0] && x[1] === t[1]) === i);
  let last;
  for (const [m, c] of tries) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audio ? micConstraints(m, raw, stereo) : false,
        video: video ? camConstraints(c, res, fps) : false
      });
      return { stream, micFell: audio && m !== mic, camFell: video && c !== cam };
    } catch (err) {
      last = err;
      if (!RECOVERABLE.includes(err.name)) throw err;
    }
  }
  throw last;
}

export async function openMic(deviceId, raw, stereo) {
  const o = await openMedia({ mic: deviceId, raw, stereo });
  return { stream: o.stream, fellBack: o.micFell };
}

export async function openCam(deviceId, res, fps) {
  const o = await openMedia({ audio: false, video: true, cam: deviceId, res, fps });
  return { stream: o.stream, fellBack: o.camFell };
}

// Misuratore di livello: valore efficace e picco, in decibel rispetto al massimo (0 dB = distorsione).
export class Meter {
  constructor(stream) {
    this.ctx = new AudioContext();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.ctx.createMediaStreamSource(stream).connect(this.analyser);
    this.buf = new Float32Array(this.analyser.fftSize);
  }

  read() {
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0, peak = 0;
    for (let i = 0; i < this.buf.length; i++) { const v = Math.abs(this.buf[i]); sum += v * v; if (v > peak) peak = v; }
    const db = v => (v > 0.00001 ? 20 * Math.log10(v) : -100);
    return { rms: db(Math.sqrt(sum / this.buf.length)), peak: db(peak) };
  }

  close() { this.ctx.close().catch(() => {}); }
}
// posizione sulla barra: da −60 dB (vuota) a 0 dB (piena)
export const meterPos = db => Math.max(0, Math.min(1, (db + 60) / 60));

function wavHeader(dataBytes, sampleRate, channels) {
  const v = new DataView(new ArrayBuffer(44));
  const put = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  put(0, 'RIFF'); v.setUint32(4, 36 + dataBytes, true); put(8, 'WAVE');
  put(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * channels * 2, true);
  v.setUint16(32, channels * 2, true); v.setUint16(34, 16, true);
  put(36, 'data'); v.setUint32(40, dataBytes, true);
  return v.buffer;
}

export class Recorder {
  constructor() { this.active = false; this.started = 0; }

  get elapsed() { return this.active ? (performance.now() - this.started) / 1000 : 0; }

  async start({ mode = 'audio', deviceId = '', raw = true, format = 'wav', stereo = false, cam = '', res = '1080', fps = 30, sideWav = true } = {}) {
    if (this.active) return;
    const opened = await openMedia({ mic: deviceId, raw, stereo, video: mode === 'video', cam, res, fps });
    this.stream = opened.stream;
    this.fellBack = opened.micFell;
    this.camFell = opened.camFell;
    this.micLabel = this.stream.getAudioTracks()[0]?.label || '';
    const vt = this.stream.getVideoTracks()[0];
    this.camLabel = vt?.label || '';
    this.videoInfo = vt ? vt.getSettings() : null;
    this.mode = mode;
    // solo audio: WAV oppure compresso. Video: filmato con audio compresso e, a richiesta, WAV separato.
    this.wav = wavSupported && (mode === 'audio' ? format === 'wav' : sideWav);
    this.encoded = mode === 'video' || !this.wav;
    this.armed = !this.encoded; // con il video, il WAV comincia nello stesso istante del filmato
    try {
      if (this.wav) await this._startWav(stereo, this.encoded ? 1024 : 4096);
      if (this.encoded) this._startEncoded();
    } catch (err) {
      this.stream.getTracks().forEach(t => t.stop());
      this.ctx?.close().catch(() => {});
      throw err;
    }
    this.started = performance.now();
    this.active = true;
  }

  async _startWav(stereo, blockSize) {
    const ctx = this.ctx = new AudioContext({ latencyHint: 'playback' });
    await ctx.audioWorklet.addModule(new URL('./pcm-worklet.js', import.meta.url).href);
    const channels = this.channels = stereo && (this.stream.getAudioTracks()[0].getSettings().channelCount || 1) >= 2 ? 2 : 1;
    this.rate = ctx.sampleRate;
    this.parts = [];      // blocchi già consolidati (il browser li può tenere su disco)
    this.pending = [];    // blocchi recenti, ancora in memoria
    this.pendingBytes = 0;
    this.bytes = 0;
    const node = this.node = new AudioWorkletNode(ctx, 'pcm-tap', {
      numberOfInputs: 1, numberOfOutputs: 1, channelCount: channels, channelCountMode: 'explicit', processorOptions: { size: blockSize }
    });
    node.port.onmessage = e => {
      if (!this.armed) return;
      const bufs = e.data, n = bufs[0].length;
      const pcm = new Int16Array(n * channels);
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < channels; c++) {
          const s = Math.max(-1, Math.min(1, bufs[c] ? bufs[c][i] : bufs[0][i]));
          pcm[i * channels + c] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }
      }
      this.pending.push(pcm.buffer);
      this.bytes += pcm.byteLength;
      this.pendingBytes += pcm.byteLength;
      if (this.pendingBytes > 1e6) { this.parts.push(new Blob(this.pending)); this.pending = []; this.pendingBytes = 0; }
    };
    const mute = ctx.createGain();
    mute.gain.value = 0; // il nodo deve essere collegato a un'uscita per lavorare, ma non si deve sentire nulla
    ctx.createMediaStreamSource(this.stream).connect(node).connect(mute).connect(ctx.destination);
  }

  _startEncoded() {
    const type = this.mode === 'video'
      ? pick(['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=avc1,opus', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'])
      : pick(['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/webm']);
    this.type = type;
    this.chunks = [];
    const px = this.videoInfo ? (this.videoInfo.width || 1920) * (this.videoInfo.height || 1080) : 0;
    this.mr = new MediaRecorder(this.stream, {
      mimeType: type || undefined, audioBitsPerSecond: 192000,
      // circa 8 Mbit/s a 1080p, in proporzione per le altre risoluzioni
      videoBitsPerSecond: this.mode === 'video' ? Math.round(Math.min(24e6, Math.max(3e6, px * 3.9))) : undefined
    });
    this.mr.ondataavailable = e => { if (e.data.size) this.chunks.push(e.data); };
    this.mr.start(1000);
    this.armed = true; // il WAV parte con il filmato
  }

  // Restituisce i file prodotti: uno, oppure filmato e WAV con lo stesso inizio.
  async stop() {
    if (!this.active) return null;
    this.active = false;
    const files = [];
    if (this.encoded) {
      const mr = this.mr;
      const stopped = new Promise(resolve => { mr.onstop = resolve; });
      try { mr.stop(); } catch { /* già fermo */ }
      this.armed = false; // il WAV finisce insieme al filmato
      await Promise.race([stopped, new Promise(r => setTimeout(r, 3000))]);
      const type = (mr.mimeType || this.type || '').split(';')[0] || (this.mode === 'video' ? 'video/webm' : 'audio/webm');
      const ext = type.includes('mp4') ? (this.mode === 'video' ? 'mp4' : 'm4a') : 'webm';
      files.push({ blob: new Blob(this.chunks, { type }), ext, kind: this.mode });
    }
    if (this.wav) {
      if (!this.encoded) { this.node.disconnect(); await new Promise(r => setTimeout(r, 60)); } // lascia arrivare l'ultimo blocco
      this.node.port.onmessage = null;
      this.node.disconnect();
      await this.ctx.close().catch(() => {});
      this.ctx = null;
      let pcm = new Blob([...this.parts, ...this.pending]);
      if (this.encoded) {
        // allinea il WAV all'audio del filmato: toglie o aggiunge i pochi millisecondi di scarto all'inizio
        const frame = this.channels * 2, off = await this._wavOffset(pcm);
        this.alignMs = off === null ? null : Math.round(off / this.rate * 1000);
        if (off > 0) pcm = pcm.slice(off * frame);
        else if (off < 0) pcm = new Blob([new ArrayBuffer(-off * frame), pcm]);
      }
      files.push({ blob: new Blob([wavHeader(pcm.size, this.rate, this.channels), pcm], { type: 'audio/wav' }), ext: 'wav', kind: 'audio' });
      this.parts = this.pending = null;
    }
    this.chunks = null;
    this.stream.getTracks().forEach(t => t.stop());
    this.stream = null;
    return { files, mode: this.mode, alignMs: this.alignMs };
  }

  // Di quanti campioni il WAV è in anticipo (positivo) o in ritardo (negativo) rispetto all'audio del filmato.
  // Le due tracce vengono dallo stesso microfono: si confrontano i primi secondi e si cerca lo scarto che le sovrappone.
  async _wavOffset(pcmBlob) {
    try {
      const rate = this.rate, ch = this.channels, secs = 12, D = 8;
      const head = await new Blob(this.chunks.slice(0, secs + 2)).arrayBuffer();
      const v = (await new OfflineAudioContext(1, 1, rate).decodeAudioData(head)).getChannelData(0);
      const raw = new Int16Array(await pcmBlob.slice(0, secs * rate * ch * 2).arrayBuffer());
      const n = Math.min(v.length, Math.floor(raw.length / ch));
      if (n < rate * 1.5) return null;
      const w = new Float32Array(n);
      for (let i = 0; i < n; i++) w[i] = raw[i * ch] / 32768;
      const max = Math.min(Math.round(rate * 0.4), Math.floor(n / 3));
      const score = (a, b, from, to, lag) => { // somiglianza fra a[i] e b[i + lag]
        let dot = 0, ea = 0, eb = 0;
        for (let i = from; i < to; i++) { const x = a[i], y = b[i + lag]; dot += x * y; ea += x * x; eb += y * y; }
        return ea && eb ? dot / Math.sqrt(ea * eb) : 0;
      };
      const dec = a => { const o = new Float32Array(Math.floor(a.length / D)); for (let i = 0; i < o.length; i++) { let t = 0; for (let k = 0; k < D; k++) t += a[i * D + k]; o[i] = t / D; } return o; };
      const vd = dec(v.subarray(0, n)), wd = dec(w), md = Math.ceil(max / D), nd = Math.min(vd.length, wd.length);
      let best = 0, top = -2;
      const all = [];
      for (let lag = -md; lag <= md; lag++) { const sc = score(vd, wd, md, nd - md, lag); all.push([lag, sc]); if (sc > top) top = sc; }
      if (top < 0.3) return null; // tracce troppo diverse per fidarsi (per esempio silenzio digitale)
      // con un suono periodico più scarti si equivalgono: vale quello più piccolo
      best = all.filter(x => x[1] >= top - 0.03).sort((x, y) => Math.abs(x[0]) - Math.abs(y[0]))[0][0];
      let fine = best * D; top = -2;
      const from = max + D, to = Math.min(n - max - D, from + rate * 5);
      for (let lag = best * D - D; lag <= best * D + D; lag++) { const sc = score(v, w, from, to, lag); if (sc > top) { top = sc; fine = lag; } }
      return fine;
    } catch { return null; }
  }
}
