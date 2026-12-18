// Registrazione durante la lettura: audio in WAV non compresso (o compresso), oppure audio e video dalla webcam.

const pick = list => list.find(t => globalThis.MediaRecorder?.isTypeSupported(t)) || '';

export const recorderSupported = !!(globalThis.MediaRecorder && navigator.mediaDevices?.getUserMedia);
export const wavSupported = !!(globalThis.AudioWorkletNode && globalThis.AudioContext);

export async function listMics() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(d => d.kind === 'audioinput' && d.deviceId);
  } catch { return []; }
}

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

  async start({ mode = 'audio', deviceId = '', raw = true, format = 'wav', stereo = false } = {}) {
    if (this.active) return;
    const audio = {
      deviceId: deviceId ? { ideal: deviceId } : undefined,
      channelCount: { ideal: stereo ? 2 : 1 },
      // per una voce da podcast si lascia il segnale com'è, senza i filtri da videochiamata
      echoCancellation: !raw, noiseSuppression: !raw, autoGainControl: !raw
    };
    const video = mode === 'video' ? { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } : false;
    this.stream = await navigator.mediaDevices.getUserMedia({ audio, video });
    this.mode = mode;
    this.wav = mode === 'audio' && format === 'wav' && wavSupported;
    try {
      if (this.wav) await this._startWav(stereo);
      else this._startEncoded();
    } catch (err) {
      this.stream.getTracks().forEach(t => t.stop());
      throw err;
    }
    this.started = performance.now();
    this.active = true;
  }

  async _startWav(stereo) {
    const ctx = this.ctx = new AudioContext({ latencyHint: 'playback' });
    await ctx.audioWorklet.addModule(new URL('./pcm-worklet.js', import.meta.url).href);
    const channels = this.channels = stereo && (this.stream.getAudioTracks()[0].getSettings().channelCount || 1) >= 2 ? 2 : 1;
    this.rate = ctx.sampleRate;
    this.parts = [];      // blocchi già consolidati (il browser li può tenere su disco)
    this.pending = [];    // blocchi recenti, ancora in memoria
    this.bytes = 0;
    const node = this.node = new AudioWorkletNode(ctx, 'pcm-tap', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: channels, channelCountMode: 'explicit' });
    node.port.onmessage = e => {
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
      if (this.pending.length >= 120) { this.parts.push(new Blob(this.pending)); this.pending = []; } // ogni 10 s circa
    };
    const mute = ctx.createGain();
    mute.gain.value = 0; // il nodo deve essere collegato a un'uscita per lavorare, ma non si deve sentire nulla
    ctx.createMediaStreamSource(this.stream).connect(node).connect(mute).connect(ctx.destination);
  }

  _startEncoded() {
    const type = this.mode === 'video'
      ? pick(['video/mp4;codecs=avc1,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'])
      : pick(['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/webm']);
    this.type = type;
    this.chunks = [];
    this.mr = new MediaRecorder(this.stream, {
      mimeType: type || undefined, audioBitsPerSecond: 192000,
      videoBitsPerSecond: this.mode === 'video' ? 8000000 : undefined
    });
    this.mr.ondataavailable = e => { if (e.data.size) this.chunks.push(e.data); };
    this.mr.start(1000);
  }

  async stop() {
    if (!this.active) return null;
    this.active = false;
    let out;
    if (this.wav) {
      this.node.disconnect();
      await new Promise(r => setTimeout(r, 60)); // lascia arrivare l'ultimo blocco
      this.node.port.onmessage = null;
      await this.ctx.close().catch(() => {});
      const blob = new Blob([wavHeader(this.bytes, this.rate, this.channels), ...this.parts, ...this.pending], { type: 'audio/wav' });
      this.parts = this.pending = null;
      out = { blob, ext: 'wav', mode: 'audio', rate: this.rate, channels: this.channels };
    } else {
      const mr = this.mr;
      await new Promise(resolve => { mr.onstop = resolve; try { mr.stop(); } catch { resolve(); } });
      const type = (mr.mimeType || this.type || '').split(';')[0] || (this.mode === 'video' ? 'video/webm' : 'audio/webm');
      const ext = type.includes('mp4') ? (this.mode === 'video' ? 'mp4' : 'm4a') : 'webm';
      out = { blob: new Blob(this.chunks, { type }), ext, mode: this.mode };
      this.chunks = [];
    }
    this.stream.getTracks().forEach(t => t.stop());
    this.stream = null;
    return out;
  }
}
