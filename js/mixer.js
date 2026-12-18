// Mixer: apre microfoni e telecamera, regola guadagno, muto e ascolto in cuffia,
// e fornisce a chi registra un'unica uscita audio. Vive finché qualcuno lo usa (pannello o registrazione).
import { openMedia, listMics } from './recorder.js';

export const FEATURES = [
  ['meter', 'Misuratore di livello', 'La barra con i picchi e l’avviso se il segnale distorce.'],
  ['devices', 'Scelta del microfono', 'L’elenco dei microfoni collegati, da cambiare senza uscire dal prompter.'],
  ['gain', 'Guadagno d’ingresso', 'Alza o abbassa il volume registrato di ogni microfono.'],
  ['mute', 'Muto', 'Zittisce un microfono senza fermare la registrazione.'],
  ['monitor', 'Ascolto in cuffia', 'Senti in cuffia ciò che viene registrato. Con le casse fa fischiare.'],
  ['second', 'Secondo microfono', 'Due microfoni insieme, su due canali separati o mescolati.'],
  ['camera', 'Telecamera', 'Scelta della telecamera, anteprima, risoluzione e fotogrammi al secondo.']
];
export const FEATURE_DEFAULTS = { meter: true, devices: true, gain: true, mute: true, monitor: false, second: false, camera: true };
export const has = (s, f) => ({ ...FEATURE_DEFAULTS, ...(s.mixFeatures || {}) })[f] !== false;

const db = v => (v > 0.00001 ? 20 * Math.log10(v) : -100);
const lin = d => Math.pow(10, d / 20);

// Ciò che, se cambia, obbliga a riaprire i dispositivi.
export function mixConfig(s) {
  return {
    mic: s.recDevice || '', second: has(s, 'second') && !!s.mic2On, mic2: s.mic2Device || '',
    raw: !!s.recRaw, stereo: !!s.recStereo, split: s.micSplit !== false,
    video: s.workMode !== 'read' && s.recMode === 'video', cam: s.camDevice || '', res: s.camRes, fps: s.camFps
  };
}

export class Mixer {
  constructor() { this.users = new Set(); this.inputs = []; this.key = ''; this.queue = Promise.resolve(); this.locked = false; }

  get open() { return !!this.ctx; }

  // Chi usa il mixer lo dichiara; i dispositivi si riaprono solo se la configurazione è cambiata.
  use(user, cfg) {
    const run = async () => {
      const key = JSON.stringify(cfg);
      this.users.add(user);
      if (this.ctx && (key === this.key || this.locked)) return this;
      this._close();
      try { await this._open(cfg); } catch (err) { this.users.delete(user); this.onChange?.(); throw err; }
      this.key = key;
      this.onChange?.();
      return this;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  release(user) {
    const run = () => { this.users.delete(user); if (!this.users.size && this.ctx) { this._close(); this.onChange?.(); } };
    this.queue = this.queue.then(run, run);
  }

  async _open(cfg) {
    const first = await openMedia({ mic: cfg.mic, raw: cfg.raw, stereo: cfg.stereo, video: cfg.video, cam: cfg.cam, res: cfg.res, fps: cfg.fps });
    const streams = [first.stream];
    const a1 = first.stream.getAudioTracks()[0];
    const inputs = [{ label: a1.label, fell: first.micFell, id: a1.getSettings().deviceId || '' }];
    this.noSecond = false;
    if (cfg.second) {
      // il secondo microfono deve essere un dispositivo diverso dal primo
      let id = cfg.mic2;
      const others = (await listMics()).filter(m => m.deviceId !== inputs[0].id);
      if (!id || id === inputs[0].id || !others.some(m => m.deviceId === id)) id = others[0]?.deviceId || '';
      if (id) {
        try {
          const second = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: id }, echoCancellation: !cfg.raw, noiseSuppression: !cfg.raw, autoGainControl: !cfg.raw } });
          streams.push(second);
          inputs.push({ label: second.getAudioTracks()[0].label, fell: !!cfg.mic2 && id !== cfg.mic2, id });
        } catch { this.noSecond = true; }
      } else this.noSecond = true;
    }
    const ctx = this.ctx = new AudioContext({ latencyHint: 'interactive' });
    ctx.resume().catch(() => {});
    const two = inputs.length === 2;
    const split = two && cfg.split;
    const srcCh = a1.getSettings().channelCount || 1;
    const ch = this.channels = split || (!two && cfg.stereo && srcCh >= 2) ? 2 : 1;
    const explicit = (node, n) => { node.channelCount = n; node.channelCountMode = 'explicit'; node.channelInterpretation = 'speakers'; return node; };
    const bus = this.bus = explicit(ctx.createGain(), ch);
    const merger = split ? ctx.createChannelMerger(2) : null;
    if (merger) merger.connect(bus);
    inputs.forEach((inp, i) => {
      const src = ctx.createMediaStreamSource(streams[i]);
      inp.gain = ctx.createGain();
      inp.mute = explicit(ctx.createGain(), split || ch === 1 ? 1 : 2);
      inp.analyser = ctx.createAnalyser();
      inp.analyser.fftSize = 2048;
      inp.buf = new Float32Array(2048);
      src.connect(inp.gain);
      inp.gain.connect(inp.analyser);
      inp.gain.connect(inp.mute);
      if (merger) inp.mute.connect(merger, 0, i); else inp.mute.connect(bus);
    });
    const dest = explicit(ctx.createMediaStreamDestination(), ch);
    bus.connect(dest);
    this.monitor = ctx.createGain();
    this.monitor.gain.value = 0;
    bus.connect(this.monitor).connect(ctx.destination);
    this.out = dest.stream;
    this.streams = streams;
    this.inputs = inputs;
    this.split = split;
    const vt = first.stream.getVideoTracks()[0] || null;
    this.videoTrack = vt;
    this.camStream = vt ? new MediaStream([vt]) : null;
    this.camLabel = vt?.label || '';
    this.camFell = first.camFell;
    this.videoInfo = vt ? vt.getSettings() : null;
    if (this.last) this.apply(this.last);
  }

  _close() {
    this.streams?.forEach(s => s.getTracks().forEach(t => t.stop()));
    this.ctx?.close().catch(() => {});
    this.ctx = this.bus = this.out = this.streams = this.videoTrack = this.camStream = this.videoInfo = null;
    this.inputs = [];
    this.key = '';
    this.worklet = null;
  }

  // Guadagno, muto e ascolto si applicano subito, anche durante la registrazione.
  apply(s) {
    this.last = s;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.inputs.forEach((inp, i) => {
      const g = has(s, 'gain') ? Number(s['gain' + (i + 1)]) || 0 : 0;
      const muted = has(s, 'mute') && !!s['mute' + (i + 1)];
      inp.gain.gain.setTargetAtTime(lin(g), t, 0.02);
      inp.mute.gain.setTargetAtTime(muted ? 0 : 1, t, 0.01);
      inp.muted = muted;
    });
    this.monitor.gain.setTargetAtTime(has(s, 'monitor') && s.monitor ? Number(s.monitorVol) || 0 : 0, t, 0.03);
  }

  // Livello di un ingresso dopo il guadagno: valore efficace e picco in dB (0 dB = distorsione).
  level(i) {
    const inp = this.inputs[i];
    if (!inp) return { rms: -100, peak: -100 };
    inp.analyser.getFloatTimeDomainData(inp.buf);
    let sum = 0, peak = 0;
    for (let k = 0; k < inp.buf.length; k++) { const v = Math.abs(inp.buf[k]); sum += v * v; if (v > peak) peak = v; }
    return { rms: db(Math.sqrt(sum / inp.buf.length)), peak: db(peak), muted: !!inp.muted };
  }

  // il più alto fra gli ingressi non in muto: è ciò che finisce nel file
  read() {
    let rms = -100, peak = -100;
    this.inputs.forEach((inp, i) => { const l = this.level(i); if (!l.muted) { rms = Math.max(rms, l.rms); peak = Math.max(peak, l.peak); } });
    return { rms, peak };
  }

  get micLabel() { return this.inputs.map(i => i.label).filter(Boolean).join(' + '); }

  async tap(blockSize) { // nodo che consegna i campioni non compressi a chi registra il WAV
    if (!this.worklet) this.worklet = this.ctx.audioWorklet.addModule(new URL('./pcm-worklet.js', import.meta.url).href);
    await this.worklet;
    const node = new AudioWorkletNode(this.ctx, 'pcm-tap', {
      numberOfInputs: 1, numberOfOutputs: 1, channelCount: this.channels, channelCountMode: 'explicit', processorOptions: { size: blockSize }
    });
    const mute = this.ctx.createGain();
    mute.gain.value = 0; // il nodo deve arrivare a un'uscita per lavorare, ma non si deve sentire
    this.bus.connect(node).connect(mute).connect(this.ctx.destination);
    return node;
  }
}
